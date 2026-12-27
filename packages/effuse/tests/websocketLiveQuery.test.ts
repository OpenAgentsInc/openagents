/**
 * Native RFC 6455 WebSocket Transport & `afterCommit` Reactive `LiveQuery` Tests (`#15111`):
 * 1. RFC 6455 §1.3 handshake vector + `@anomaly/tear` PBT frame codec tests (masking `1002`,
 *    size limits `1009`, chunked TCP streaming, 7/16-bit lengths).
 * 2. Live E2E RFC 6455 server (`app.listen({ port: 0 })`) + Node 24 `globalThis.WebSocket` +
 *    `createEffuseLiveClient`: pre-upgrade rejection (`403`/`401`, 0 slots), public/private/presence
 *    channels, raw fragmented frames + Ping/Pong, and graceful shutdown (`1001`).
 * 3. Live E2E `LiveQuery` + SQLite `Db.layer` + `db.transaction(...)`: rolled-back tx emits 0
 *    invalidations, committed tx pushes `version: 2`, unchanged invalidation suppresses duplicates.
 * 4. Live E2E multi-node `LiveQuery`: mutation commits on Replica A -> WebSocket client on Replica B
 *    receives updated snapshot via `BroadcastBackplane`.
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  createEffuseLiveClient,
  type EffuseLiveQueryErrorFrame,
  type EffuseLiveQuerySnapshotFrame
} from "../src/index.js"
import {
  computeWebSocketAcceptKey,
  createInMemoryClusterBackplane,
  createOriginAllowlistPreUpgradeGuard,
  Db,
  decodeWebSocketFrames,
  EffuseApp,
  encodeWebSocketFrame,
  LiveQuery,
  makeDbLayer,
  WS_OPCODE_CONTINUATION,
  WS_OPCODE_PING,
  WS_OPCODE_PONG,
  WS_OPCODE_TEXT,
  type PreUpgradeMiddleware
} from "../src/server/index.js"

function waitUntil(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const tick = () => {
      if (predicate()) return resolve()
      if (Date.now() - start >= timeoutMs) {
        return reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`))
      }
      setTimeout(tick, 10)
    }
    tick()
  })
}

function rawHttpUpgradeProbe(options: {
  readonly port: number
  readonly wsPath: string
  readonly headers?: Readonly<Record<string, string>> | undefined
}): Promise<{ readonly statusCode: number; readonly rawHead: string }> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: "127.0.0.1", port: options.port })
    let buf = ""
    const timer = setTimeout(() => {
      sock.destroy()
      reject(new Error("rawHttpUpgradeProbe timed out"))
    }, 3_000)

    sock.on("connect", () => {
      const key = crypto.randomBytes(16).toString("base64")
      const lines = [
        `GET ${options.wsPath} HTTP/1.1`,
        `Host: 127.0.0.1:${options.port}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13"
      ]
      for (const [k, v] of Object.entries(options.headers ?? {})) {
        lines.push(`${k}: ${v}`)
      }
      lines.push("", "")
      sock.write(lines.join("\r\n"))
    })

    sock.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8")
      const headerEnd = buf.indexOf("\r\n\r\n")
      if (headerEnd !== -1) {
        clearTimeout(timer)
        const statusLine = buf.slice(0, buf.indexOf("\r\n"))
        const match = /^HTTP\/1\.1\s+(\d{3})/.exec(statusLine)
        const statusCode = match ? Number(match[1]) : 0
        sock.destroy()
        resolve({ statusCode, rawHead: buf.slice(0, headerEnd) })
      }
    })

    sock.on("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

describe("RFC 6455 WebSocket Codec & @anomaly/tear PBT (#15111)", () => {
  it("matches the RFC 6455 §1.3 Sec-WebSocket-Accept test vector", () => {
    expect(computeWebSocketAcceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe(
      "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
    )
  })

  propTest(
    "encodeWebSocketFrame -> decodeWebSocketFrames round-trips arbitrary payloads and chunk splits",
    property(
      gen.string({ minLength: 0, maxLength: 512 }),
      gen.bool(),
      gen.int({ min: 1, max: 9 }),
      (text, masked, splitRatio) => {
        const wire = encodeWebSocketFrame({
          opcode: WS_OPCODE_TEXT,
          payload: text,
          mask: masked
        })

        // Feed in two TCP chunks split at splitRatio/10 to test streaming reassembly
        const cut = Math.max(1, Math.min(wire.length - 1, Math.floor((wire.length * splitRatio) / 10)))
        const firstPass = decodeWebSocketFrames(wire.subarray(0, cut), {
          requireMasked: masked,
          maxFrameBytes: 65_536
        })
        expect(firstPass.protocolError).toBeUndefined()
        expect(firstPass.frames.length).toBe(0)

        const combined = Buffer.concat([firstPass.remaining, wire.subarray(cut)])
        const secondPass = decodeWebSocketFrames(combined, {
          requireMasked: masked,
          maxFrameBytes: 65_536
        })
        expect(secondPass.protocolError).toBeUndefined()
        expect(secondPass.remaining.length).toBe(0)
        expect(secondPass.frames.length).toBe(1)
        expect(secondPass.frames[0]!.fin).toBe(true)
        expect(secondPass.frames[0]!.opcode).toBe(WS_OPCODE_TEXT)
        expect(secondPass.frames[0]!.masked).toBe(masked)
        expect(secondPass.frames[0]!.payload.toString("utf8")).toBe(text)
      }
    )
  )

  it("enforces RFC 6455 masking (1002), RSV bits (1002), and maxFrameBytes (1009)", () => {
    const unmasked = encodeWebSocketFrame({
      opcode: WS_OPCODE_TEXT,
      payload: "hello",
      mask: false
    })
    const maskedErr = decodeWebSocketFrames(unmasked, { requireMasked: true })
    expect(maskedErr.protocolError?.closeCode).toBe(1002)

    const oversized = encodeWebSocketFrame({
      opcode: WS_OPCODE_TEXT,
      payload: "x".repeat(300),
      mask: true
    })
    const sizeErr = decodeWebSocketFrames(oversized, { requireMasked: true, maxFrameBytes: 128 })
    expect(sizeErr.protocolError?.closeCode).toBe(1009)

    const rsvFrame = Buffer.from(
      encodeWebSocketFrame({ opcode: WS_OPCODE_TEXT, payload: "hi", mask: true })
    )
    rsvFrame[0] = rsvFrame[0]! | 0x40
    const rsvErr = decodeWebSocketFrames(rsvFrame, { requireMasked: true })
    expect(rsvErr.protocolError?.closeCode).toBe(1002)
  })
})

describe("Live E2E RFC 6455 WebSocket Transport + Broadcast Channels (#15111)", () => {
  it("rejects unauthorized/disallowed upgrades BEFORE 101 Switching Protocols with 0 allocated slots", async () => {
    const originGuard = createOriginAllowlistPreUpgradeGuard([
      "https://allowed.example.test"
    ])
    const headerAuth: PreUpgradeMiddleware = (req) =>
      Effect.succeed(
        req.headers["x-ws-token"] === "valid-secret"
          ? {
              allow: true as const,
              actor: { id: "u_1", name: "Ada" }
            }
          : {
              allow: false as const,
              status: 401 as const,
              reason: "Missing or invalid x-ws-token"
            }
      )

    const app = EffuseApp.define({
      name: "ws-preupgrade-test",
      realtime: {
        preUpgradeMiddleware: [originGuard, headerAuth]
      }
    })

    const server = await Effect.runPromise(app.listen({ port: 0, installSignalHandlers: false }))
    try {
      const badOrigin = await rawHttpUpgradeProbe({
        port: server.port,
        wsPath: "/_effuse/ws",
        headers: {
          Origin: "https://evil.example.test",
          "x-ws-token": "valid-secret"
        }
      })
      expect(badOrigin.statusCode).toBe(403)
      expect(server.activeWebSocketCount()).toBe(0)

      const badAuth = await rawHttpUpgradeProbe({
        port: server.port,
        wsPath: "/_effuse/ws",
        headers: {
          Origin: "https://allowed.example.test",
          "x-ws-token": "wrong"
        }
      })
      expect(badAuth.statusCode).toBe(401)
      expect(server.activeWebSocketCount()).toBe(0)

      const okUpgrade = await rawHttpUpgradeProbe({
        port: server.port,
        wsPath: "/_effuse/ws",
        headers: {
          Origin: "https://allowed.example.test",
          "x-ws-token": "valid-secret"
        }
      })
      expect(okUpgrade.statusCode).toBe(101)
    } finally {
      await server.closePromise()
    }
  })

  it("delivers public, private, and presence channel events over live WebSocket and drains cleanly on close (1001)", async () => {
    const attachActor: PreUpgradeMiddleware = () =>
      Effect.succeed({
        allow: true as const,
        actor: { id: "user_42", name: "Grace" }
      })

    const app = EffuseApp.define({
      name: "ws-channels-e2e",
      channels: (ch) => {
        ch.public("announcements")
        ch.private("private-orders.{orderId}", (ctx, params) =>
          Effect.succeed(params["orderId"] === "ord_1" && (ctx.user as { id?: string } | null)?.id === "user_42")
        )
        ch.presence("presence-room.{roomId}", (ctx) => {
          const actor = ctx.user as { id?: string; name?: string } | null | undefined
          return Effect.succeed(actor?.id ? { id: actor.id, name: actor.name } : null)
        })
      },
      realtime: {
        preUpgradeMiddleware: [attachActor]
      }
    })

    const server = await Effect.runPromise(app.listen({ port: 0, installSignalHandlers: false }))
    expect(server.wsUrl).toBe(`ws://127.0.0.1:${server.port}/_effuse/ws`)

    let closeCodeReceived: number | undefined
    const client = createEffuseLiveClient({
      url: server.wsUrl!,
      webSocketFactory: (url) => {
        const ws = new globalThis.WebSocket(url)
        ws.addEventListener("close", (ev) => {
          closeCodeReceived = ev.code
        })
        return ws as unknown as ReturnType<
          NonNullable<Parameters<typeof createEffuseLiveClient>[0]["webSocketFactory"]>
        >
      }
    })

    try {
      await client.connect()
      await waitUntil(() => server.activeWebSocketCount() === 1)

      const publicEvents: Array<{ event: string; payload: unknown }> = []
      let publicSubscribed = false
      client.subscribeChannel("announcements", {
        onSubscribed: () => {
          publicSubscribed = true
        },
        onEvent: (event, payload) => {
          publicEvents.push({ event, payload })
        }
      })

      const privateEvents: Array<{ event: string; payload: unknown }> = []
      let privateSubscribed = false
      client.subscribeChannel("private-orders.ord_1", {
        onSubscribed: () => {
          privateSubscribed = true
        },
        onEvent: (event, payload) => {
          privateEvents.push({ event, payload })
        }
      })

      let deniedCode: string | undefined
      client.subscribeChannel("private-orders.ord_999", {
        onEvent: () => {},
        onError: (err) => {
          deniedCode = err.code
        }
      })

      let presenceMembers: ReadonlyArray<unknown> | undefined
      client.subscribeChannel("presence-room.lobby", {
        onSubscribed: (info) => {
          presenceMembers = info.members
        },
        onEvent: () => {}
      })

      await waitUntil(
        () =>
          publicSubscribed &&
          privateSubscribed &&
          deniedCode === "channel_unauthorized" &&
          Array.isArray(presenceMembers)
      )

      expect(presenceMembers?.length).toBe(1)

      await Effect.runPromise(
        app.broadcastHub.broadcast({
          channel: "announcements",
          event: "news.posted",
          payload: { title: "Effuse Realtime Live" }
        })
      )
      await Effect.runPromise(
        app.broadcastHub.broadcast({
          channel: "private-orders.ord_1",
          event: "order.shipped",
          payload: { tracking: "TRK-77" }
        })
      )

      await waitUntil(() => publicEvents.length === 1 && privateEvents.length === 1)
      expect(publicEvents[0]).toEqual({
        event: "news.posted",
        payload: { title: "Effuse Realtime Live" }
      })
      expect(privateEvents[0]).toEqual({
        event: "order.shipped",
        payload: { tracking: "TRK-77" }
      })
    } finally {
      await server.closePromise()
    }

    await waitUntil(() => closeCodeReceived !== undefined)
    expect(closeCodeReceived).toBe(1001)
    expect(server.activeWebSocketCount()).toBe(0)
  })

  it("handles raw RFC 6455 fragmented continuation frames and Ping -> Pong control frames", async () => {
    const app = EffuseApp.define({ name: "ws-frag-ping-test" })
    const server = await Effect.runPromise(app.listen({ port: 0, installSignalHandlers: false }))

    try {
      const result = await new Promise<{ readonly pongPayload: string; readonly jsonReply: string }>(
        (resolve, reject) => {
          const sock = net.createConnection({ host: "127.0.0.1", port: server.port })
          const timer = setTimeout(() => {
            sock.destroy()
            reject(new Error("raw fragmented/ping test timed out"))
          }, 3_000)

          let upgraded = false
          let rawBuf: Buffer = Buffer.alloc(0)
          let pongPayload = ""
          let jsonReply = ""

          sock.on("connect", () => {
            const key = crypto.randomBytes(16).toString("base64")
            sock.write(
              [
                `GET /_effuse/ws HTTP/1.1`,
                `Host: 127.0.0.1:${server.port}`,
                "Upgrade: websocket",
                "Connection: Upgrade",
                `Sec-WebSocket-Key: ${key}`,
                "Sec-WebSocket-Version: 13",
                "",
                ""
              ].join("\r\n")
            )
          })

          sock.on("data", (chunk: Buffer) => {
            rawBuf = rawBuf.length === 0 ? chunk : Buffer.concat([rawBuf, chunk])
            if (!upgraded) {
              const idx = rawBuf.indexOf("\r\n\r\n")
              if (idx === -1) return
              upgraded = true
              rawBuf = rawBuf.subarray(idx + 4)

              // Send a RFC 6455 Ping frame + a 2-fragment masked JSON ping message
              const pingFrame = encodeWebSocketFrame({
                opcode: WS_OPCODE_PING,
                payload: "hb-1",
                mask: true
              })
              const frag1 = encodeWebSocketFrame({
                opcode: WS_OPCODE_TEXT,
                payload: '{"type":',
                fin: false,
                mask: true
              })
              const frag2 = encodeWebSocketFrame({
                opcode: WS_OPCODE_CONTINUATION,
                payload: '"ping"}',
                fin: true,
                mask: true
              })
              sock.write(Buffer.concat([pingFrame, frag1, frag2]))
            }

            if (upgraded && rawBuf.length > 0) {
              const decoded = decodeWebSocketFrames(rawBuf, { requireMasked: false })
              rawBuf = decoded.remaining
              for (const frame of decoded.frames) {
                if (frame.opcode === WS_OPCODE_PONG) {
                  pongPayload = frame.payload.toString("utf8")
                } else if (frame.opcode === WS_OPCODE_TEXT) {
                  const text = frame.payload.toString("utf8")
                  try {
                    const parsed = JSON.parse(text) as { type?: string }
                    if (parsed.type === "pong") {
                      jsonReply = text
                    }
                  } catch {
                    // ignore non-json
                  }
                }
              }
              if (pongPayload.length > 0 && jsonReply.length > 0) {
                clearTimeout(timer)
                sock.destroy()
                resolve({ pongPayload, jsonReply })
              }
            }
          })

          sock.on("error", (err) => {
            clearTimeout(timer)
            reject(err)
          })
        }
      )

      expect(result.pongPayload).toBe("hb-1")
      expect(JSON.parse(result.jsonReply)).toEqual({ type: "pong" })
    } finally {
      await server.closePromise()
    }
  })

  it("supports disabling WebSocket realtime via realtime.enabled = false", async () => {
    const app = EffuseApp.define({
      name: "ws-disabled-test",
      realtime: { enabled: false }
    })
    const server = await Effect.runPromise(app.listen({ port: 0, installSignalHandlers: false }))
    try {
      expect(server.wsUrl).toBeUndefined()
      expect(server.activeWebSocketCount()).toBe(0)
    } finally {
      await server.closePromise()
    }
  })
})

describe("Live E2E Reactive LiveQuery + SQLite afterCommit + Multi-Node Backplane (#15111)", () => {
  const TaskRowSchema = Schema.Struct({
    id: Schema.Number,
    board_id: Schema.String,
    title: Schema.String
  })

  const tasksListQuery = LiveQuery.define({
    name: "tasks:list",
    argsSchema: Schema.Struct({
      boardId: Schema.String
    }),
    resultSchema: Schema.Array(TaskRowSchema),
    topics: (args) => [`board:${args.boardId}`],
    authorize: (args) => args.boardId !== "forbidden",
    run: (args) =>
      Effect.gen(function* () {
        const db = yield* Db
        const rows = yield* db.query<{ id: number; board_id: string; title: string }>(
          "SELECT id, board_id, title FROM tasks WHERE board_id = ? ORDER BY id ASC",
          [args.boardId]
        )
        return rows
      })
  })

  it("pushes initial snapshot, ignores rolled-back tx, pushes on committed tx, suppresses unchanged diffs, and enforces args/auth", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const db = yield* Db
          yield* db.exec(
            "CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, board_id TEXT NOT NULL, title TEXT NOT NULL)"
          )

          const app = EffuseApp.define({
            name: "live-query-sqlite-e2e",
            realtime: {
              liveQueries: [tasksListQuery]
            }
          })

          const server = yield* app.listen({ port: 0, installSignalHandlers: false })
          const client = createEffuseLiveClient({ url: server.wsUrl! })

          try {
            yield* Effect.promise(() => client.connect())

            const snapshots: Array<EffuseLiveQuerySnapshotFrame<ReadonlyArray<{ id: number; board_id: string; title: string }>>> = []
            client.watchQuery<ReadonlyArray<{ id: number; board_id: string; title: string }>>(
              "tasks:list",
              { boardId: "b1" },
              {
                onSnapshot: (snap) => {
                  snapshots.push(snap)
                }
              }
            )

            // 1. Initial snapshot arrives at version 1 with []
            yield* Effect.promise(() => waitUntil(() => snapshots.length === 1))
            expect(snapshots[0]!.version).toBe(1)
            expect(snapshots[0]!.data).toEqual([])

            // 2. Rolled-back transaction must emit ZERO invalidations
            class ForcedRollbackError extends Schema.TaggedError<ForcedRollbackError>()(
              "ForcedRollbackError",
              {}
            ) {}
            const rolledBackExit = yield* Effect.exit(
              db.transaction(
                Effect.gen(function* () {
                  yield* db.exec("INSERT INTO tasks (board_id, title) VALUES (?, ?)", [
                    "b1",
                    "Should Roll Back"
                  ])
                  yield* app.liveQueryInvalidator.invalidateTopic("board:b1")
                  return yield* Effect.fail(new ForcedRollbackError())
                })
              )
            )
            expect(rolledBackExit._tag).toBe("Failure")
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 80)))
            expect(snapshots.length).toBe(1)

            // 3. Committed transaction pushes version 2 automatically
            yield* db.transaction(
              Effect.gen(function* () {
                yield* db.exec("INSERT INTO tasks (board_id, title) VALUES (?, ?)", [
                  "b1",
                  "Ship Effuse LiveQuery"
                ])
                yield* app.liveQueryInvalidator.invalidateTopic("board:b1")
              })
            )
            yield* Effect.promise(() => waitUntil(() => snapshots.length === 2))
            expect(snapshots[1]!.version).toBe(2)
            expect(snapshots[1]!.data).toEqual([
              { id: 1, board_id: "b1", title: "Ship Effuse LiveQuery" }
            ])

            // 4. Re-invalidating with identical data suppresses duplicate snapshots (SHA-256 diff)
            yield* app.liveQueryInvalidator.invalidateTopic("board:b1")
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 80)))
            expect(snapshots.length).toBe(2)

            // 5. Invalid args and unauthorized query return structured live_query.error frames
            const errors: Array<EffuseLiveQueryErrorFrame> = []
            client.watchQuery("tasks:list", { boardId: 123 as unknown as string }, {
              onSnapshot: () => {},
              onError: (err) => errors.push(err)
            })
            client.watchQuery("tasks:list", { boardId: "forbidden" }, {
              onSnapshot: () => {},
              onError: (err) => errors.push(err)
            })
            yield* Effect.promise(() => waitUntil(() => errors.length === 2))
            const codes = errors.map((e) => e.code).sort()
            expect(codes).toEqual(["invalid_args", "unauthorized"])
          } finally {
            client.close()
            yield* server.close()
          }
        }).pipe(Effect.provide(makeDbLayer({ dialect: "sqlite", writeUrl: ":memory:" })))
      )
    )
  })

  it("propagates LiveQuery invalidations across Replica A -> Replica B over BroadcastBackplane", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "effuse-lq-cluster-"))
    const dbFile = path.join(tmpDir, "shared.sqlite")

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const db = yield* Db
            yield* db.exec(
              "CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, board_id TEXT NOT NULL, title TEXT NOT NULL)"
            )

            const clusterBackplane = createInMemoryClusterBackplane("lq-cluster")

            const appA = EffuseApp.define({
              name: "replica-a",
              realtime: {
                nodeId: "node-a",
                backplane: clusterBackplane,
                liveQueries: [tasksListQuery]
              }
            })
            const appB = EffuseApp.define({
              name: "replica-b",
              realtime: {
                nodeId: "node-b",
                backplane: clusterBackplane,
                liveQueries: [tasksListQuery]
              }
            })

            const serverA = yield* appA.listen({ port: 0, installSignalHandlers: false })
            const serverB = yield* appB.listen({ port: 0, installSignalHandlers: false })

            // Client connects strictly to Replica B
            const clientB = createEffuseLiveClient({ url: serverB.wsUrl! })
            try {
              yield* Effect.promise(() => clientB.connect())

              const snapshots: Array<EffuseLiveQuerySnapshotFrame<ReadonlyArray<{ id: number; board_id: string; title: string }>>> = []
              clientB.watchQuery<ReadonlyArray<{ id: number; board_id: string; title: string }>>(
                "tasks:list",
                { boardId: "shared" },
                {
                  onSnapshot: (snap) => snapshots.push(snap)
                }
              )

              yield* Effect.promise(() => waitUntil(() => snapshots.length === 1))
              expect(snapshots[0]!.version).toBe(1)
              expect(snapshots[0]!.data).toEqual([])

              // Mutation + invalidation commits on Replica A
              yield* db.transaction(
                Effect.gen(function* () {
                  yield* db.exec("INSERT INTO tasks (board_id, title) VALUES (?, ?)", [
                    "shared",
                    "Created on Replica A"
                  ])
                  yield* appA.liveQueryInvalidator.invalidateTopic("board:shared")
                })
              )

              // Replica B receives backplane invalidation and pushes version 2 to clientB
              yield* Effect.promise(() => waitUntil(() => snapshots.length === 2))
              expect(snapshots[1]!.version).toBe(2)
              expect(snapshots[1]!.data).toEqual([
                { id: 1, board_id: "shared", title: "Created on Replica A" }
              ])
            } finally {
              clientB.close()
              yield* serverA.close()
              yield* serverB.close()
            }
          }).pipe(Effect.provide(makeDbLayer({ dialect: "sqlite", writeUrl: dbFile })))
        )
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
