import { Effect, Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  authorizeChannelSubscription,
  type BlindTlsTunnelBroadcastSink,
  type BroadcastEnvelope,
  broadcastToChannel,
  createBroadcastHub,
  createChannelRegistry,
  createChannelSubscriptionContext,
  createOriginAllowlistPreUpgradeGuard,
  runPreUpgradeMiddleware,
  type SealedNotifyRelaySink
} from "../src/server/broadcast.ts"

describe("@openagentsinc/coalesce/server Realtime Broadcast & Memory-Amplification Hardening (#15087)", () => {
  it("registers public, private, and presence channels (both callback and options overloads) and resolves parameters deterministically", async () => {
    const channels = createChannelRegistry()

    channels
      .public("system.announcements", {
        events: {
          maintenance: Schema.Struct({ message: Schema.String })
        }
      })
      .private<{ readonly accountId: string }>("orders.{orderId}", (ctx, params) =>
        Effect.gen(function* () {
          const actor = yield* ctx.auth.requireActor<{ readonly accountId: string }>()
          return actor.accountId === `acct_${params["orderId"]}`
        })
      )
      .presence<{ readonly id: string; readonly handle: string }, { readonly handle: string }>(
        "rooms.{roomId}",
        {
          authorizeMember: (ctx, params) =>
            Effect.gen(function* () {
              const actor = yield* ctx.auth.requireActor<{
                readonly id: string
                readonly handle: string
              }>()
              if (params["roomId"] === "forbidden") return false
              return {
                id: actor.id,
                info: { handle: actor.handle }
              }
            }),
          events: {
            "cursor.moved": Schema.Struct({ x: Schema.Number, y: Schema.Number })
          }
        }
      )

    expect(channels.listDefinitions()).toHaveLength(3)
    expect(channels.resolve("orders.42")?.params).toEqual({ orderId: "42" })
    expect(channels.resolve("private-orders.42")?.params).toEqual({ orderId: "42" })
    expect(channels.resolve("presence-rooms.lobby")?.params).toEqual({ roomId: "lobby" })
    expect(channels.resolve("orders..42")).toBeUndefined()
    expect(channels.resolve("orders/42")).toBeUndefined()
    expect(channels.resolve("unknown.channel")).toBeUndefined()
  })

  it("executes pre-upgrade WebSocket/SSE middleware before allocating socket state", async () => {
    let rateLimiterCalled = false
    const middlewares = [
      createOriginAllowlistPreUpgradeGuard(["https://app.openagents.com"]),
      (req: Parameters<typeof runPreUpgradeMiddleware>[0]) => {
        rateLimiterCalled = true
        if (req.clientIp?.startsWith("2001:db8:dead:beef:")) {
          return {
            allow: false as const,
            status: 429 as const,
            reason: "IPv6 /64 realtime rate limit exceeded.",
            responseHeaders: { "Retry-After": "30" }
          }
        }
        return {
          allow: true as const,
          actor: { id: "usr_1" },
          metadata: { rateLimitBucket: "ok" }
        }
      }
    ]

    // 1. Disallowed Origin rejected BEFORE rate-limiter or upgrade
    const badOrigin = await Effect.runPromise(
      runPreUpgradeMiddleware(
        {
          transport: "websocket",
          path: "/broadcasting/ws",
          origin: "https://evil.example.org",
          headers: {}
        },
        middlewares
      )
    )
    expect(badOrigin.allowed).toBe(false)
    if (!badOrigin.allowed) {
      expect(badOrigin.status).toBe(403)
    }
    expect(rateLimiterCalled).toBe(false)

    // 2. Throttled IPv6 /64 prefix rejected with 429 before upgrade
    const throttled = await Effect.runPromise(
      runPreUpgradeMiddleware(
        {
          transport: "sse",
          path: "/broadcasting/sse",
          origin: "https://app.openagents.com",
          clientIp: "2001:db8:dead:beef::99",
          headers: {}
        },
        middlewares
      )
    )
    expect(throttled.allowed).toBe(false)
    if (!throttled.allowed) {
      expect(throttled.status).toBe(429)
      expect(throttled.responseHeaders["Retry-After"]).toBe("30")
    }

    // 3. Valid request passes with enriched actor & metadata
    const allowed = await Effect.runPromise(
      runPreUpgradeMiddleware(
        {
          transport: "websocket",
          path: "/broadcasting/ws",
          origin: "https://app.openagents.com",
          clientIp: "2001:db8:cafe:1::1",
          headers: {}
        },
        middlewares
      )
    )
    expect(allowed.allowed).toBe(true)
    if (allowed.allowed) {
      expect(allowed.request.actor).toEqual({ id: "usr_1" })
      expect(allowed.metadata["rateLimitBucket"]).toBe("ok")
    }
  })

  it("immediately discards untrusted channel_data on public channels without JSON.parse and defers parsing on private/presence until AFTER authorization succeeds", async () => {
    const channels = createChannelRegistry()
    channels
      .public("status.feed")
      .private<{ readonly id: string; readonly allowedOrder: string }>(
        "orders.{orderId}",
        (ctx, params) =>
          Effect.gen(function* () {
            const actor = yield* ctx.auth.requireActor<{
              readonly id: string
              readonly allowedOrder: string
            }>()
            return actor.allowedOrder === params["orderId"]
          })
      )
      .presence<{ readonly id: string; readonly role: string }, { readonly role: string }>(
        "rooms.{roomId}",
        (ctx, params) =>
          Effect.gen(function* () {
            const actor = yield* ctx.auth.requireActor<{
              readonly id: string
              readonly role: string
            }>()
            if (params["roomId"] !== "eng") return null
            return { id: actor.id, info: { role: actor.role } }
          })
      )

    const guestCtx = createChannelSubscriptionContext({ socketId: "sock_guest" })

    // 1. Public channel receives 256 KiB of malformed/hostile `channel_data` -> dropped WITHOUT parsing!
    const hugeMalformedPayload = `${"{".repeat(128 * 1024)}not-json-${"x".repeat(128 * 1024)}`
    const pubSub = await Effect.runPromise(
      authorizeChannelSubscription({
        registry: channels,
        channel: "status.feed",
        ctx: guestCtx,
        rawChannelData: hugeMalformedPayload
      })
    )
    expect(pubSub.kind).toBe("public")
    expect(pubSub.channelDataDropped).toBe(true)
    expect(pubSub.parsedChannelData).toBeUndefined()

    // 2. Unauthorized private & presence subscriptions with malformed/oversized `channel_data` MUST
    //    fail with 403 `channel_unauthorized` (proving `channel_data` was NOT parsed before auth!).
    const unauthPrivate = await Effect.runPromise(
      Effect.result(
        authorizeChannelSubscription({
          registry: channels,
          channel: "orders.999",
          ctx: createChannelSubscriptionContext({
            socketId: "sock_unauth",
            actor: { id: "usr_1", allowedOrder: "100" }
          }),
          rawChannelData: hugeMalformedPayload
        })
      )
    )
    expect(Result.isFailure(unauthPrivate)).toBe(true)
    if (Result.isFailure(unauthPrivate)) {
      expect(unauthPrivate.failure.code).toBe("channel_unauthorized")
      expect(unauthPrivate.failure.status).toBe(403)
    }

    const unauthPresence = await Effect.runPromise(
      Effect.result(
        authorizeChannelSubscription({
          registry: channels,
          channel: "rooms.secret",
          ctx: createChannelSubscriptionContext({
            socketId: "sock_unauth_pres",
            actor: { id: "usr_1", role: "member" }
          }),
          rawChannelData: "{{invalid-json"
        })
      )
    )
    expect(Result.isFailure(unauthPresence)).toBe(true)
    if (Result.isFailure(unauthPresence)) {
      expect(unauthPresence.failure.code).toBe("channel_unauthorized")
      expect(unauthPresence.failure.status).toBe(403)
    }

    // 3. Authorized private channel enforces byte-length (413) & nesting depth (422) bounds!
    const authOrderCtx = createChannelSubscriptionContext({
      socketId: "sock_auth",
      actor: { id: "usr_1", allowedOrder: "100" }
    })

    const tooLargeAfterAuth = await Effect.runPromise(
      Effect.result(
        authorizeChannelSubscription({
          registry: channels,
          channel: "orders.100",
          ctx: authOrderCtx,
          rawChannelData: JSON.stringify({ pad: "a".repeat(8_192) }),
          maxChannelDataBytes: 1_024
        })
      )
    )
    expect(Result.isFailure(tooLargeAfterAuth)).toBe(true)
    if (Result.isFailure(tooLargeAfterAuth)) {
      expect(tooLargeAfterAuth.failure.code).toBe("channel_data_too_large")
      expect(tooLargeAfterAuth.failure.status).toBe(413)
    }

    let deeplyNested: Record<string, unknown> = { leaf: 1 }
    for (let i = 0; i < 12; i++) {
      deeplyNested = { child: deeplyNested }
    }
    const tooDeepAfterAuth = await Effect.runPromise(
      Effect.result(
        authorizeChannelSubscription({
          registry: channels,
          channel: "orders.100",
          ctx: authOrderCtx,
          rawChannelData: JSON.stringify(deeplyNested),
          maxChannelDataDepth: 6
        })
      )
    )
    expect(Result.isFailure(tooDeepAfterAuth)).toBe(true)
    if (Result.isFailure(tooDeepAfterAuth)) {
      expect(tooDeepAfterAuth.failure.code).toBe("channel_data_complexity_exceeded")
      expect(tooDeepAfterAuth.failure.status).toBe(422)
    }

    // 4. Presence channel ignores client-spoofed `user_id`/`user_info` and uses server `authorizeMember`!
    const validPresence = await Effect.runPromise(
      authorizeChannelSubscription({
        registry: channels,
        channel: "rooms.eng",
        ctx: createChannelSubscriptionContext({
          socketId: "sock_eng",
          actor: { id: "usr_verified_7", role: "staff" }
        }),
        rawChannelData: JSON.stringify({
          user_id: "spoofed_root_admin",
          user_info: { role: "superadmin" },
          cursorColor: "cyan"
        })
      })
    )
    expect(validPresence.member).toEqual({
      id: "usr_verified_7",
      info: { role: "staff" }
    })
  })

  it("broadcasts schema-validated events with exceptSocketId exclusion and relays to BlindTlsTunnelBroadcastSink + SealedNotifyRelaySink", async () => {
    const channels = createChannelRegistry()
    channels.presence<{ readonly id: string }, { readonly name: string }>(
      "rooms.{roomId}",
      {
        authorizeMember: (ctx) =>
          Effect.gen(function* () {
            const actor = yield* ctx.auth.requireActor<{
              readonly id: string
              readonly name: string
            }>()
            return { id: actor.id, info: { name: actor.name } }
          }),
        events: {
          "message.posted": Schema.Struct({
            body: Schema.String,
            authorId: Schema.String
          })
        }
      }
    )

    const tunnelFrames: Array<{
      readonly envelope: BroadcastEnvelope<unknown>
      readonly exceptSocketId?: string | undefined
    }> = []
    const sealedWakes: Array<{
      readonly channel: string
      readonly event: string
      readonly byteLength: number
      readonly exceptSocketId?: string | undefined
    }> = []

    const blindTlsSink: BlindTlsTunnelBroadcastSink = {
      tunnelId: "oa3e-pq-tunnel-1",
      publishFrame: (envelope, opts) =>
        Effect.sync(() => {
          tunnelFrames.push({ envelope, exceptSocketId: opts?.exceptSocketId })
          return { deliveredPeerCount: 2 }
        })
    }

    const sealedNotifySink: SealedNotifyRelaySink = {
      sealAndPublishWake: (wake) =>
        Effect.sync(() => {
          sealedWakes.push({
            channel: wake.channel,
            event: wake.event,
            byteLength: wake.serializedPayloadUtf8.byteLength,
            exceptSocketId: wake.exceptSocketId
          })
          return { queuedWakeCount: 1 }
        })
    }

    const hub = createBroadcastHub({
      registry: channels,
      blindTlsSink,
      sealedNotifySink
    })

    const receivedByA: Array<BroadcastEnvelope<unknown>> = []
    const receivedByB: Array<BroadcastEnvelope<unknown>> = []

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* hub.subscribeSocket({
          channel: "rooms.general",
          socket: {
            socketId: "sock_a",
            send: (env) => {
              receivedByA.push(env)
            }
          },
          ctx: createChannelSubscriptionContext({
            socketId: "sock_a",
            actor: { id: "u_alice", name: "Alice" }
          })
        })
        yield* hub.subscribeSocket({
          channel: "rooms.general",
          socket: {
            socketId: "sock_b",
            send: (env) => {
              receivedByB.push(env)
            }
          },
          ctx: createChannelSubscriptionContext({
            socketId: "sock_b",
            actor: { id: "u_bob", name: "Bob" }
          })
        })
      })
    )

    expect(hub.presenceMembers("rooms.general")).toEqual([
      { id: "u_alice", info: { name: "Alice" } },
      { id: "u_bob", info: { name: "Bob" } }
    ])

    // Broadcast from `sock_a` excluding `sock_a` (`exceptSocketId`)
    const receipt = await Effect.runPromise(
      hub.broadcast({
        channel: "rooms.general",
        event: "message.posted",
        payload: { body: "Shipped Wave C11!", authorId: "u_alice" },
        exceptSocketId: "sock_a"
      })
    )

    expect(receipt.deliveredSocketIds).toEqual(["sock_b"])
    expect(receipt.skippedSocketId).toBe("sock_a")
    expect(receipt.tunnelDeliveredPeers).toBe(2)
    expect(receipt.sealedWakeCount).toBe(1)
    expect(receivedByA).toHaveLength(0)
    expect(receivedByB).toHaveLength(1)
    expect(receivedByB[0]?.payload).toEqual({
      body: "Shipped Wave C11!",
      authorId: "u_alice"
    })
    expect(tunnelFrames).toHaveLength(1)
    expect(tunnelFrames[0]?.exceptSocketId).toBe("sock_a")
    expect(sealedWakes).toHaveLength(1)
    expect(sealedWakes[0]?.byteLength).toBeGreaterThan(20)

    // Invalid schema payload fails closed with 422 before delivering to any socket!
    const badSchemaRes = await Effect.runPromise(
      Effect.result(
        broadcastToChannel({
          registry: channels,
          subscribers: new Map(),
          channel: "rooms.general",
          event: "message.posted",
          payload: { body: 12345 }
        })
      )
    )
    expect(Result.isFailure(badSchemaRes)).toBe(true)
    if (Result.isFailure(badSchemaRes)) {
      expect(badSchemaRes.failure.code).toBe("event_schema_invalid")
      expect(badSchemaRes.failure.status).toBe(422)
    }
  })
})
