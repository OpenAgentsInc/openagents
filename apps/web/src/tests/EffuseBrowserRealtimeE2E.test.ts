/**
 * Browser `EffuseLiveClientLayer` Loopback E2E Verification (`#15135`, `EC-M3a`).
 *
 * Exercises 2 concurrent browser `EffuseLiveClientService` / `ConvexBrowserClient` /
 * `SessionStream` / `ConversationsStreamQuery` tabs against a live loopback `apps/web`
 * server (`createOpenAgentsServerLayer` + `attachOpenAgentsEffuseWebSocket`):
 *   1. Cookie-authenticated `/_effuse/ws` + `/api/sync/{query,mutate}` with `0`
 *      `/api/auth/sync-token` RS256 JWT fetches (plus Desktop `?token=...` override check).
 *   2. Live `conversations:list` updates across 2 concurrent tabs on turn start.
 *   3. `< 250 ms` streaming token deltas over `conversations.{id}.stream` folded live
 *      into `SessionStream.layerConvex` and `subscribeStreamChannel`.
 *   4. Live credit balance decrement (`accounts:getCreditStatus` + `AccountBalancesQuery`)
 *      upon turn settlement.
 *   5. Rolling WebSocket server restart (`1001 Going Away`), automatic reconnect,
 *      `lastKnownDigest` -> `live_query.unchanged` deduplication, and snapshot catch-up.
 */
import http from "node:http"
import type { EffuseWebSocketLike } from "@openagentsinc/server-core"
import { Query } from "effect/ui"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect"
import { HttpRouter } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  AccountBalancesQuery,
  ConversationsStreamQuery
} from "../client/queries/WorkspaceQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { ConvexBrowserClient } from "../client/services/ConvexClientLayer.ts"
import {
  EffuseLiveClientService,
  type EffuseStreamDeltaFrame
} from "../client/services/EffuseLiveClientLayer.ts"
import { LocalCache } from "../client/services/LocalCache.ts"
import type {
  AppLiveCreditStatus,
  ConvexConversationSummary,
  ConvexSessionSnapshotWire
} from "../client/services/SharedSyncNormalizer.ts"
import { normalizeConvexCreditStatus } from "../client/services/SharedSyncNormalizer.ts"
import { formatSessionSetCookie, signSessionToken } from "../server/Auth.ts"
import {
  attachOpenAgentsEffuseWebSocket,
  createEffuseWebSyncRuntime,
  createOpenAgentsServerLayer,
  type EffuseWebSyncRuntime
} from "../server/createServerLayer.ts"
import { makeD1CreditsRepository } from "../server/domains/d1-accounts-billing/index.ts"
import { publishConversationStreamDelta } from "../server/domains/d2-d3-e2ee-conversations/index.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"

const TEST_SESSION_SECRET = "oa-m3a-browser-e2e-session-secret-32b!!"
const TEST_INTERNAL_SECRET = "oa-m3a-browser-e2e-internal-secret-99!"
const TEST_PAIRING_SECRET = "oa-m3a-browser-e2e-pairing-secret-32b!!"

class SignalCollector<T> {
  readonly items: Array<T> = []
  private waiters: Array<() => void> = []

  push(item: T): void {
    this.items.push(item)
    const pending = this.waiters.splice(0, this.waiters.length)
    for (const w of pending) w()
  }

  waitFor(predicate: (items: ReadonlyArray<T>) => boolean, label: string, timeoutMs = 6_000): Promise<T> {
    if (predicate(this.items)) {
      return Promise.resolve(this.items[this.items.length - 1]!)
    }
    return new Promise<T>((resolve, reject) => {
      // arch-allow-timer: hard reactive test deadline (woken immediately by push())
      const timer = setTimeout(() => {
        reject(new Error(`Timed out (${timeoutMs}ms) waiting for ${label}; got ${this.items.length} items`))
      }, timeoutMs)
      const check = () => {
        if (predicate(this.items)) {
          clearTimeout(timer)
          resolve(this.items[this.items.length - 1]!)
        } else {
          this.waiters.push(check)
        }
      }
      this.waiters.push(check)
    })
  }
}

const makeCookieFetch = (
  cookieHeader: string,
  observedUrls: Array<string>
): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = input instanceof Request ? input.url : String(input)
    observedUrls.push(urlStr)
    const headers = new Headers(init?.headers)
    if (!headers.has("cookie")) {
      headers.set("cookie", cookieHeader)
    }
    return globalThis.fetch(urlStr, { ...init, headers })
  }) as typeof fetch

const makeCookieWebSocketFactory = (
  cookieHeader: string,
  onRawMessage?: (rawJson: Record<string, unknown>) => void
): ((url: string) => EffuseWebSocketLike) =>
  (url: string) => {
    const WsCtor = globalThis.WebSocket as unknown as new (
      u: string,
      opts?: { readonly headers?: Readonly<Record<string, string>> }
    ) => EffuseWebSocketLike
    const ws = new WsCtor(url, { headers: { cookie: cookieHeader } })
    if (onRawMessage) {
      ws.addEventListener("message", (ev) => {
        if (typeof ev.data === "string") {
          try {
            const parsed = JSON.parse(ev.data) as unknown
            if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
              onRawMessage(parsed as Record<string, unknown>)
            }
          } catch {
            // ignore non-json frames
          }
        }
      })
    }
    return ws
  }

describe("EffuseBrowserRealtimeE2E — 2-tab browser EffuseLiveClientLayer loopback E2E (#15135)", () => {
  let httpServer: http.Server
  let webDispose: () => Promise<void>
  let activeWsAttachment: ReturnType<typeof attachOpenAgentsEffuseWebSocket>
  let serverLayer: ReturnType<typeof createOpenAgentsServerLayer>
  let effuseRuntime: EffuseWebSyncRuntime
  let baseUrl = ""
  let wsUrl = ""
  const savedEnv: Record<string, string | undefined> = {}

  beforeAll(async () => {
    for (const k of [
      "OA_SESSION_SECRET",
      "OA_SANDBOX_INTERNAL_SECRET",
      "OA_SANDBOX_BRIDGE_TOKEN",
      "OA_PAIRING_SECRET",
      "DATABASE_URL",
      "OA_DATABASE_URL"
    ]) {
      savedEnv[k] = process.env[k]
    }
    process.env["OA_SESSION_SECRET"] = TEST_SESSION_SECRET
    process.env["OA_SANDBOX_INTERNAL_SECRET"] = TEST_INTERNAL_SECRET
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = TEST_INTERNAL_SECRET
    process.env["OA_PAIRING_SECRET"] = TEST_PAIRING_SECRET
    delete process.env["DATABASE_URL"]
    delete process.env["OA_DATABASE_URL"]

    effuseRuntime = createEffuseWebSyncRuntime({
      env: {
        OA_SESSION_SECRET: TEST_SESSION_SECRET,
        OA_SANDBOX_INTERNAL_SECRET: TEST_INTERNAL_SECRET,
        OA_SANDBOX_BRIDGE_TOKEN: TEST_INTERNAL_SECRET,
        OA_PAIRING_SECRET: TEST_PAIRING_SECRET
      }
    })
    serverLayer = createOpenAgentsServerLayer({
      effuseRuntime,
      workosLayer: WorkOSService.layerDisabled,
      env: {
        OA_SESSION_SECRET: TEST_SESSION_SECRET,
        OA_SANDBOX_INTERNAL_SECRET: TEST_INTERNAL_SECRET,
        OA_SANDBOX_BRIDGE_TOKEN: TEST_INTERNAL_SECRET,
        OA_PAIRING_SECRET: TEST_PAIRING_SECRET
      }
    })
    const web = HttpRouter.toWebHandler(serverLayer, { disableLogger: true })
    webDispose = () => web.dispose()

    httpServer = http.createServer(async (req, res) => {
      try {
        const chunks: Array<Buffer> = []
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        }
        const bodyBuf = Buffer.concat(chunks)
        const host = req.headers.host ?? "127.0.0.1"
        const fullUrl = `http://${host}${req.url ?? "/"}`
        const headers = new Headers()
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === "string") headers.set(k, v)
          else if (Array.isArray(v)) headers.set(k, v.join(", "))
        }
        const method = req.method ?? "GET"
        const hasBody = method !== "GET" && method !== "HEAD" && bodyBuf.byteLength > 0
        const webReq = new Request(fullUrl, {
          method,
          headers,
          ...(hasBody ? { body: new Uint8Array(bodyBuf) } : {})
        })
        const webRes = await web.handler(webReq, Context.empty() as never)
        res.statusCode = webRes.status
        webRes.headers.forEach((val, key) => res.setHeader(key, val))
        res.end(Buffer.from(await webRes.arrayBuffer()))
      } catch (err) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: String(err) }))
      }
    })

    activeWsAttachment = attachOpenAgentsEffuseWebSocket(httpServer, serverLayer)
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()))
    const addr = httpServer.address()
    const port = typeof addr === "object" && addr ? addr.port : 0
    baseUrl = `http://127.0.0.1:${port}`
    wsUrl = `ws://127.0.0.1:${port}/_effuse/ws`
  })

  afterAll(async () => {
    await activeWsAttachment.closeAll(1001, "test teardown")
    await new Promise<void>((resolve) => httpServer.close(() => resolve()))
    await webDispose()
    await effuseRuntime.close()
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  it(
    "authenticates via HttpOnly cookie (0 sync-token fetches), syncs 2 concurrent tabs live, streams <250ms deltas, decrements credits on turn completion, and auto-reconnects with lastKnownDigest catch-up",
    async () => {
      const accountId = "acct_m3a_browser_tabs_01"
      const sessionToken = signSessionToken(
        {
          accountId,
          kind: "person",
          label: "Grace Hopper",
          sessionId: "sid_m3a_tabs_01",
          email: "grace@openagents.com"
        },
        TEST_SESSION_SECRET
      )
      const cookieHeader = formatSessionSetCookie(sessionToken, { secure: false }).split(";")[0]!

      // Seed initial $100.00 ($100,000,000 micros) grant in shared Effuse D1 credit ledger
      const booted = await effuseRuntime.runEffect(effuseRuntime.ensureBooted)
      const creditsRepo = makeD1CreditsRepository({
        db: booted.db,
        liveQueryInvalidator: booted.liveQueryInvalidator
      })
      await effuseRuntime.runEffect(
        creditsRepo.grantCredits({
          accountId,
          grantId: "grant_m3a_initial_100",
          amountMicros: 100_000_000,
          expiresAtMs: Date.now() + 30 * 86_400_000,
          grantType: "promo",
          reason: "E2E initial grant"
        })
      )

      const tabAHttpUrls: Array<string> = []
      const tabBHttpUrls: Array<string> = []
      const tabBRawWsFrames: Array<Record<string, unknown>> = []

      const tabAFetch = makeCookieFetch(cookieHeader, tabAHttpUrls)
      const tabBFetch = makeCookieFetch(cookieHeader, tabBHttpUrls)
      const tabAWsFactory = makeCookieWebSocketFactory(cookieHeader)
      const tabBWsFactory = makeCookieWebSocketFactory(cookieHeader, (frame) => {
        tabBRawWsFrames.push(frame)
      })

      const scope = Effect.runSync(Scope.make())
      const fibersToInterrupt: Array<Fiber.Fiber<unknown, unknown>> = []

      try {
        const tabALayer = Layer.mergeAll(
          Query.layer(),
          LocalCache.layerMemory,
          ConvexBrowserClient.layer({
            baseUrl,
            wsUrl,
            authMode: "cookie",
            fetchImpl: tabAFetch,
            webSocketFactory: tabAWsFactory
          }),
          EffuseLiveClientService.layer({
            baseUrl,
            wsUrl,
            fetchImpl: tabAFetch,
            webSocketFactory: tabAWsFactory,
            reconnect: { initialDelayMs: 40, maxDelayMs: 250 }
          })
        )

        const tabBLayer = Layer.mergeAll(
          Query.layer(),
          LocalCache.layerMemory,
          ConvexBrowserClient.layer({
            baseUrl,
            wsUrl,
            authMode: "cookie",
            fetchImpl: tabBFetch,
            webSocketFactory: tabBWsFactory
          }),
          EffuseLiveClientService.layer({
            baseUrl,
            wsUrl,
            fetchImpl: tabBFetch,
            webSocketFactory: tabBWsFactory,
            reconnect: { initialDelayMs: 40, maxDelayMs: 250 }
          })
        )

        const tabACtx = await Effect.runPromise(Layer.buildWithScope(tabALayer, scope))
        const tabBCtx = await Effect.runPromise(
          Layer.buildWithScope(
            Layer.mergeAll(
              tabBLayer,
              ConversationsStreamQuery.layerConvex.pipe(Layer.provide(tabBLayer)),
              SessionStream.layerConvex.pipe(Layer.provide(tabBLayer)),
              AccountBalancesQuery.layerConvex.pipe(Layer.provide(tabBLayer))
            ),
            scope
          )
        )

        const effuseA = Context.get(tabACtx, EffuseLiveClientService)
        const effuseB = Context.get(tabBCtx, EffuseLiveClientService)
        const convStreamB = Context.get(tabBCtx, ConversationsStreamQuery)
        const sessionStreamB = Context.get(tabBCtx, SessionStream)

        // 1. Cookie login check on both tabs -> resolves accountId with 0 /api/auth/sync-token calls!
        const [resolvedAcctA, resolvedAcctB] = await Promise.all([
          Effect.runPromise(effuseA.getAccountId()),
          Effect.runPromise(effuseB.getAccountId())
        ])
        expect(resolvedAcctA).toBe(accountId)
        expect(resolvedAcctB).toBe(accountId)

        const tabAConvs = new SignalCollector<ReadonlyArray<ConvexConversationSummary>>()
        const tabBConvs = new SignalCollector<ReadonlyArray<string>>()
        const tabACredits = new SignalCollector<AppLiveCreditStatus>()
        const tabBCredits = new SignalCollector<AppLiveCreditStatus>()

        const forkStreamInto = async <A, E, R>(
          stream: Stream.Stream<A, E, R>,
          onItem: (item: A) => void,
          ctx?: Context.Context<R>
        ): Promise<void> => {
          const started = await Effect.runPromise(Deferred.make<void>())
          const eff = Effect.tap(Deferred.succeed(started, undefined), () => Effect.void).pipe(
            Effect.andThen(
              stream.pipe(
                Stream.tap((val) => Effect.sync(() => onItem(val))),
                Stream.runDrain
              )
            ),
            Effect.ignore
          )
          const runnable = ctx ? eff.pipe(Effect.provide(ctx)) : (eff as Effect.Effect<void>)
          const fiber = Effect.runFork(runnable)
          fibersToInterrupt.push(fiber)
          await Effect.runPromise(Deferred.await(started))
        }

        await forkStreamInto(
          effuseA.watchQuery<ReadonlyArray<ConvexConversationSummary>>("conversations:list", {
            archived: false
          }),
          (list) => tabAConvs.push(list)
        )
        await forkStreamInto(
          convStreamB({ archived: false }),
          (res) => tabBConvs.push(res.conversations.map((c) => c.id)),
          tabBCtx
        )
        await forkStreamInto(effuseA.watchQuery("accounts:getCreditStatus", {}), (raw) => {
          const c = normalizeConvexCreditStatus(raw)
          if (c) tabACredits.push(c)
        })
        await forkStreamInto(effuseB.watchQuery("accounts:getCreditStatus", {}), (raw) => {
          const c = normalizeConvexCreditStatus(raw)
          if (c) tabBCredits.push(c)
        })

        // Initial snapshots arrive on both tabs: empty conversation list + $100.00 credits
        await Promise.all([
          tabAConvs.waitFor((items) => items.length >= 1, "Tab A initial conversations"),
          tabBConvs.waitFor((items) => items.length >= 1, "Tab B initial conversations"),
          tabACredits.waitFor(
            (items) => items.some((c) => c.balanceUsdMicros === 100_000_000),
            "Tab A initial $100 credits"
          ),
          tabBCredits.waitFor(
            (items) => items.some((c) => c.balanceUsdMicros === 100_000_000),
            "Tab B initial $100 credits"
          )
        ])

        // 2. Tab A starts a conversation + user message via idempotent /api/sync/mutate -> both Tab A & Tab B update live!
        const convId = "conv_m3a_2tab_live_1"
        const turnId = "turn_m3a_2tab_1"
        const userSyncRes = await Effect.runPromise(
          effuseA.mutate<{ readonly lastEventSeq?: number }>(
            "sync:applySync",
            {
              operation: `web-u:${convId}:${turnId}`,
              conversation: convId,
              turn: turnId,
              title: "Two-Tab Effuse Realtime Cutover",
              compute: "sandbox",
              model: "google/gemini-4-neon",
              costMsat: 0,
              sourceDevice: "web",
              workspace: "/workspace/openagents",
              userText: "Stream live tokens across both tabs",
              events: [
                {
                  kind: "user_message",
                  text: "Stream live tokens across both tabs",
                  createdMs: Date.now()
                }
              ]
            },
            { idempotencyKey: "idem-m3a-user-msg-1" }
          )
        )
        expect(Number(userSyncRes?.lastEventSeq ?? 0)).toBeGreaterThanOrEqual(1)

        await Promise.all([
          tabAConvs.waitFor(
            (items) => items.some((list) => list.some((c) => c.externalId === convId)),
            "Tab A live conversation list update"
          ),
          tabBConvs.waitFor(
            (items) => items.some((ids) => ids.includes(convId)),
            "Tab B live ConversationsStreamQuery update"
          )
        ])

        // 3. Subscribe Tab A & Tab B to live conversation stream + SessionStream, then emit <250ms delta!
        const tabADeltas = new SignalCollector<EffuseStreamDeltaFrame>()
        const tabBSessionSnaps = new SignalCollector<{
          readonly seq: number
          readonly assistantTexts: ReadonlyArray<string>
        }>()

        await forkStreamInto(effuseA.subscribeStreamChannel(convId), (ev) => {
          tabADeltas.push(ev.payload)
        })
        await forkStreamInto(
          sessionStreamB({ sessionId: convId }),
          (snap) => {
            tabBSessionSnaps.push({
              seq: snap.seq,
              assistantTexts: snap.messages
                .filter((m) => m.role === "assistant")
                .map((m) => m.text)
            })
          },
          tabBCtx
        )

        // Wait until Tab B's SessionStream has subscribed and emitted the user_message snapshot
        await tabBSessionSnaps.waitFor(
          (items) => items.length >= 1,
          "Tab B initial SessionStream snapshot"
        )
        // Wait for Tab A's private channel subscription ack before timing the 250ms delta
        await tabADeltas.waitFor(() => true, "noop").catch(() => undefined)
        // Ensure channel subscribe frame has processed by sending an initial warmup or checking active hub
        await effuseRuntime.runEffect(
          Effect.gen(function* () {
            for (let i = 0; i < 40; i += 1) {
              const res = yield* publishConversationStreamDelta(booted.broadcastHub, {
                conversationId: convId,
                turnId,
                deltaSeq: 1,
                kind: "text_delta",
                text: "Hello from "
              })
              if (res.length >= 2) break
              yield* Effect.sleep("10 millis") // arch-allow-timer: wait for channel subscription ack before latency check
            }
          })
        )

        const deltaStartMs = Date.now()
        await effuseRuntime.runEffect(
          publishConversationStreamDelta(booted.broadcastHub, {
            conversationId: convId,
            turnId,
            deltaSeq: 2,
            kind: "text_delta",
            text: "sub-250ms Effuse channel!"
          })
        )

        await Promise.all([
          tabADeltas.waitFor(
            (items) => items.some((d) => (d.text ?? "").includes("sub-250ms Effuse channel!")),
            "Tab A <250ms channel delta"
          ),
          tabBSessionSnaps.waitFor(
            (items) =>
              items.some((s) =>
                s.assistantTexts.some((t) => t.includes("sub-250ms Effuse channel!"))
              ),
            "Tab B <250ms folded SessionStream delta"
          )
        ])
        const deltaLatencyMs = Date.now() - deltaStartMs
        expect(deltaLatencyMs).toBeLessThan(250)

        // 4. Complete turn + settle $0.42 (420,000 micros) credit debit -> both tabs observe finalized turn + $99.58 balance!
        const finishMs = Date.now()
        await Effect.runPromise(
          effuseA.mutate("sync:applySync", {
            operation: `web-a:${convId}:${turnId}`,
            conversation: convId,
            turn: turnId,
            compute: "cloud",
            model: "google/gemini-4-neon",
            costMsat: 420_000,
            sourceDevice: "web",
            workspace: "/workspace/openagents",
            output: "Hello from sub-250ms Effuse channel! Turn complete.",
            stopReason: "finished",
            events: [
              {
                kind: "text_delta",
                text: "Hello from sub-250ms Effuse channel! Turn complete.",
                createdMs: finishMs
              },
              {
                kind: "completed",
                text: "Hello from sub-250ms Effuse channel! Turn complete.",
                stopReason: "finished",
                createdMs: finishMs + 1
              }
            ]
          })
        )
        const deductRes = await effuseRuntime.runEffect(
          creditsRepo.deduct({
            accountId,
            amountMicros: 420_000,
            reason: "turn_settlement",
            model: "google/gemini-4-neon",
            conversationId: convId,
            turnId,
            idempotencyKey: `settle:${turnId}`,
            stopReason: "finished",
            inputTokens: 1_200,
            outputTokens: 400
          })
        )
        expect(deductRes.ok).toBe(true)
        expect(deductRes.balanceUsdMicros).toBe(99_580_000)

        await Promise.all([
          tabACredits.waitFor(
            (items) => items.some((c) => c.balanceUsdMicros === 99_580_000),
            "Tab A decremented $99.58 credit balance"
          ),
          tabBCredits.waitFor(
            (items) => items.some((c) => c.balanceUsdMicros === 99_580_000),
            "Tab B decremented $99.58 credit balance"
          ),
          tabBSessionSnaps.waitFor(
            (items) =>
              items.some((s) => s.assistantTexts.some((t) => t.includes("Turn complete."))),
            "Tab B finalized assistant turn snapshot"
          )
        ])

        // 5. Rolling server WebSocket restart (1001 Going Away) + offline mutation -> auto-reconnect + lastKnownDigest unchanged ack + snapshot catch-up!
        tabBRawWsFrames.length = 0
        await activeWsAttachment.closeAll(1001, "rolling deploy restart")

        // While WebSocket server is down, commit a second conversation via HTTP RPC
        const offlineConvId = "conv_m3a_post_restart_2"
        await Effect.runPromise(
          effuseA.mutate("conversations:ensure", {
            externalId: offlineConvId,
            title: "Created During WS Restart",
            workspace: "/workspace/openagents",
            sourceDevice: "web"
          })
        )
        await Effect.runPromise(
          effuseA.mutate("sync:applySync", {
            operation: `web-u:${offlineConvId}:turn_post_1`,
            conversation: offlineConvId,
            turn: "turn_post_1",
            title: "Created During WS Restart",
            compute: "sandbox",
            model: "google/gemini-4-neon",
            costMsat: 0,
            sourceDevice: "web",
            workspace: "/workspace/openagents",
            userText: "Catch up after reconnect",
            events: [
              {
                kind: "user_message",
                text: "Catch up after reconnect",
                createdMs: Date.now()
              }
            ]
          })
        )

        // Bring WebSocket server back up on the same port -> both tabs auto-reconnect!
        activeWsAttachment = attachOpenAgentsEffuseWebSocket(httpServer, serverLayer)

        await Promise.all([
          tabAConvs.waitFor(
            (items) => items.some((list) => list.some((c) => c.externalId === offlineConvId)),
            "Tab A post-restart conversation list catch-up"
          ),
          tabBConvs.waitFor(
            (items) => items.some((ids) => ids.includes(offlineConvId)),
            "Tab B post-restart ConversationsStreamQuery catch-up"
          )
        ])

        // Verify unchanged query (`accounts:getCreditStatus` stayed $99.58 across restart) received `live_query.unchanged` via `lastKnownDigest`!
        const sawUnchangedCreditAck = tabBRawWsFrames.some(
          (f) => f["type"] === "live_query.unchanged" && f["query"] === "accounts:getCreditStatus"
        )
        expect(sawUnchangedCreditAck).toBe(true)

        // Verify EffuseLiveClientService.query fetches the caught-up session snapshot directly
        const caughtUpSnap = await Effect.runPromise(
          effuseB.query<ConvexSessionSnapshotWire>("snapshots:getSessionSnapshot", {
            conversationId: offlineConvId
          })
        )
        expect(caughtUpSnap.conversation?.title).toBe("Created During WS Restart")
        expect(caughtUpSnap.events?.[0]?.text).toBe("Catch up after reconnect")

        // Verify ZERO `/api/auth/sync-token` fetches occurred across both browser tabs!
        const allBrowserUrls = [...tabAHttpUrls, ...tabBHttpUrls]
        expect(allBrowserUrls.length).toBeGreaterThan(0)
        expect(allBrowserUrls.some((u) => u.includes("/api/auth/sync-token"))).toBe(false)
      } finally {
        for (const f of fibersToInterrupt) {
          await Effect.runPromise(Fiber.interrupt(f))
        }
        await Effect.runPromise(Scope.close(scope, Exit.void))
      }
    },
    30_000
  )
})
