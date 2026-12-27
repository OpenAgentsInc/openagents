/**
 * Multi-Node `BroadcastBackplane` Tests (`#15110`):
 * 1. `@anomaly/tear` PBT across N cluster replicas using `createInMemoryClusterBackplane`.
 * 2. Real loopback TCP RESP2 Redis Pub/Sub wire test (`createRedisPubSubBackplane`).
 * 3. Real loopback TCP PostgreSQL v3 `LISTEN` / `NOTIFY` (`'A'` `NotificationResponse`) wire test
 *    (`createPostgresListenNotifyBackplane`) + 8000-byte payload guard.
 */
import * as net from "node:net"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Effect, Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  BroadcastError,
  createBroadcastHub,
  createChannelRegistry,
  createChannelSubscriptionContext,
  createInMemoryClusterBackplane,
  createPostgresListenNotifyBackplane,
  createRedisPubSubBackplane,
  encodeRespCommand,
  PG_NOTIFY_MAX_PAYLOAD_BYTES,
  type BroadcastEnvelope
} from "../src/server/index.js"

function waitUntil(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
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

/**
 * Minimal loopback RESP2 server supporting AUTH, SUBSCRIBE, UNSUBSCRIBE, and PUBLISH.
 */
function startLoopbackRedisPubSubServer(): Promise<{
  readonly port: number
  readonly close: () => Promise<void>
}> {
  return new Promise((resolve, reject) => {
    const channelSubs = new Map<string, Set<net.Socket>>()
    const sockets = new Set<net.Socket>()

    const parseCommands = (
      buf: Buffer
    ): { readonly commands: Array<Array<string>>; readonly rest: Buffer } => {
      const commands: Array<Array<string>> = []
      let offset = 0
      while (offset < buf.length) {
        if (buf[offset] !== 0x2a) break
        const headerEnd = buf.indexOf("\r\n", offset)
        if (headerEnd === -1) break
        const count = Number(buf.subarray(offset + 1, headerEnd).toString("utf8"))
        let cur = headerEnd + 2
        const parts: Array<string> = []
        let incomplete = false
        for (let i = 0; i < count; i++) {
          if (cur >= buf.length || buf[cur] !== 0x24) {
            incomplete = true
            break
          }
          const lenEnd = buf.indexOf("\r\n", cur)
          if (lenEnd === -1) {
            incomplete = true
            break
          }
          const byteLen = Number(buf.subarray(cur + 1, lenEnd).toString("utf8"))
          const bodyStart = lenEnd + 2
          const bodyEnd = bodyStart + byteLen + 2
          if (buf.length < bodyEnd) {
            incomplete = true
            break
          }
          parts.push(buf.subarray(bodyStart, bodyStart + byteLen).toString("utf8"))
          cur = bodyEnd
        }
        if (incomplete) break
        commands.push(parts)
        offset = cur
      }
      return { commands, rest: buf.subarray(offset) }
    }

    const server = net.createServer((socket) => {
      sockets.add(socket)
      let recv: Buffer = Buffer.alloc(0)
      socket.on("close", () => {
        sockets.delete(socket)
        for (const set of channelSubs.values()) set.delete(socket)
      })
      socket.on("data", (chunk: Buffer) => {
        recv = recv.length === 0 ? chunk : Buffer.concat([recv, chunk])
        const { commands, rest } = parseCommands(recv)
        recv = rest
        for (const args of commands) {
          const cmd = (args[0] ?? "").toUpperCase()
          if (cmd === "AUTH" || cmd === "SELECT") {
            socket.write("+OK\r\n")
          } else if (cmd === "PING") {
            socket.write("+PONG\r\n")
          } else if (cmd === "SUBSCRIBE") {
            const ch = args[1] ?? ""
            let set = channelSubs.get(ch)
            if (!set) {
              set = new Set()
              channelSubs.set(ch, set)
            }
            set.add(socket)
            socket.write(encodeRespCommand(["subscribe", ch, 1]))
          } else if (cmd === "UNSUBSCRIBE") {
            const ch = args[1] ?? ""
            channelSubs.get(ch)?.delete(socket)
            socket.write(encodeRespCommand(["unsubscribe", ch, 0]))
          } else if (cmd === "PUBLISH") {
            const ch = args[1] ?? ""
            const msg = args[2] ?? ""
            const subs = channelSubs.get(ch)
            let count = 0
            if (subs) {
              const pushFrame = encodeRespCommand(["message", ch, msg])
              for (const peer of subs) {
                if (!peer.destroyed) {
                  peer.write(pushFrame)
                  count += 1
                }
              }
            }
            socket.write(`:${count}\r\n`)
          } else {
            socket.write("+OK\r\n")
          }
        }
      })
    })
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo
      resolve({
        port: addr.port,
        close: () =>
          new Promise<void>((res) => {
            for (const s of sockets) s.destroy()
            server.close(() => res())
          })
      })
    })
  })
}

/**
 * Minimal loopback PostgreSQL v3 wire server supporting Startup, LISTEN/UNLISTEN,
 * Extended Query `SELECT pg_notify($1, $2)`, and asynchronous `'A'` NotificationResponse frames.
 */
function startLoopbackPgListenNotifyServer(): Promise<{
  readonly port: number
  readonly close: () => Promise<void>
}> {
  const buildBackendMsg = (typeChar: string, body: Buffer): Buffer => {
    const out = Buffer.allocUnsafe(1 + 4 + body.length)
    out[0] = typeChar.charCodeAt(0)
    out.writeInt32BE(4 + body.length, 1)
    body.copy(out, 5)
    return out
  }
  const authOk = buildBackendMsg("R", Buffer.from([0, 0, 0, 0]))
  const readyForQuery = buildBackendMsg("Z", Buffer.from([0x49])) // 'I'
  const cmdComplete = (tag: string) => buildBackendMsg("C", Buffer.from(`${tag}\0`, "utf8"))
  const notificationMsg = (pid: number, channel: string, payload: string) => {
    const pidBuf = Buffer.allocUnsafe(4)
    pidBuf.writeInt32BE(pid, 0)
    return buildBackendMsg(
      "A",
      Buffer.concat([pidBuf, Buffer.from(`${channel}\0`, "utf8"), Buffer.from(`${payload}\0`, "utf8")])
    )
  }

  return new Promise((resolve, reject) => {
    const listenersByChannel = new Map<string, Set<net.Socket>>()
    const sockets = new Set<net.Socket>()

    const server = net.createServer((socket) => {
      sockets.add(socket)
      let started = false
      let buf: Buffer = Buffer.alloc(0)
      let pendingBindParams: Array<string> = []

      socket.on("close", () => {
        sockets.delete(socket)
        for (const set of listenersByChannel.values()) set.delete(socket)
      })

      socket.on("data", (chunk: Buffer) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk])
        if (!started) {
          if (buf.length < 4) return
          const startupLen = buf.readInt32BE(0)
          if (buf.length < startupLen) return
          buf = buf.subarray(startupLen)
          started = true
          socket.write(Buffer.concat([authOk, readyForQuery]))
        }

        while (buf.length >= 5) {
          const msgType = String.fromCharCode(buf[0]!)
          const msgLen = buf.readInt32BE(1)
          if (buf.length < 1 + msgLen) break
          const body = buf.subarray(5, 1 + msgLen)
          buf = buf.subarray(1 + msgLen)

          if (msgType === "Q") {
            const nul = body.indexOf(0)
            const sql = body.subarray(0, nul === -1 ? body.length : nul).toString("utf8").trim()
            const listenMatch = /^LISTEN\s+"?([A-Za-z_][A-Za-z0-9_]*)"?$/i.exec(sql)
            const unlistenMatch = /^UNLISTEN\s+"?([A-Za-z_][A-Za-z0-9_]*)"?$/i.exec(sql)
            if (listenMatch) {
              const ch = listenMatch[1]!
              let set = listenersByChannel.get(ch)
              if (!set) {
                set = new Set()
                listenersByChannel.set(ch, set)
              }
              set.add(socket)
              socket.write(Buffer.concat([cmdComplete("LISTEN"), readyForQuery]))
            } else if (unlistenMatch) {
              listenersByChannel.get(unlistenMatch[1]!)?.delete(socket)
              socket.write(Buffer.concat([cmdComplete("UNLISTEN"), readyForQuery]))
            } else {
              socket.write(Buffer.concat([cmdComplete("SELECT 1"), readyForQuery]))
            }
          } else if (msgType === "P") {
            // ParseComplete
            socket.write(buildBackendMsg("1", Buffer.alloc(0)))
          } else if (msgType === "B") {
            // Bind: portal(cstr) + stmt(cstr) + fmtCount(2) + fmts + paramCount(2) + params
            let off = body.indexOf(0) + 1
            off = body.indexOf(0, off) + 1
            const fmtCount = body.readInt16BE(off)
            off += 2 + fmtCount * 2
            const paramCount = body.readInt16BE(off)
            off += 2
            pendingBindParams = []
            for (let i = 0; i < paramCount; i++) {
              const pLen = body.readInt32BE(off)
              off += 4
              if (pLen === -1) {
                pendingBindParams.push("")
              } else {
                pendingBindParams.push(body.subarray(off, off + pLen).toString("utf8"))
                off += pLen
              }
            }
            socket.write(buildBackendMsg("2", Buffer.alloc(0)))
          } else if (msgType === "D") {
            socket.write(buildBackendMsg("n", Buffer.alloc(0)))
          } else if (msgType === "E") {
            // Execute pg_notify($1, $2) -> fan out 'A' NotificationResponse to LISTENers
            const ch = pendingBindParams[0] ?? ""
            const payload = pendingBindParams[1] ?? ""
            const subs = listenersByChannel.get(ch)
            if (subs) {
              const frame = notificationMsg(4242, ch, payload)
              for (const peer of subs) {
                if (!peer.destroyed) peer.write(frame)
              }
            }
            socket.write(cmdComplete("SELECT 1"))
          } else if (msgType === "S") {
            socket.write(readyForQuery)
          } else if (msgType === "X") {
            socket.end()
          }
        }
      })
    })
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo
      resolve({
        port: addr.port,
        close: () =>
          new Promise<void>((res) => {
            for (const s of sockets) s.destroy()
            server.close(() => res())
          })
      })
    })
  })
}

describe("Multi-Node Broadcast Pub/Sub Backplane (#15110)", () => {
  propTest(
    "@anomaly/tear PBT: N-node cluster backplane delivers every broadcast exactly once to every peer replica with 0 self-echo and honors exceptSocketId",
    property(
      gen.int({ min: 2, max: 5 }),
      gen.int({ min: 1, max: 12 }),
      gen.bool(),
      async (nodeCount, messageCount, skipSenderSocket, cx) => {
        const backplane = createInMemoryClusterBackplane("pbt-cluster")
        const hubs = Array.from({ length: nodeCount }, (_, idx) => {
          const registry = createChannelRegistry()
          registry.public("feed.updates", {
            events: {
              "item.pushed": Schema.Struct({ seq: Schema.Int, fromNode: Schema.Int })
            }
          })
          return createBroadcastHub({
            registry,
            nodeId: `node-${idx}`,
            backplane
          })
        })

        const receivedByNode: Array<Array<BroadcastEnvelope<unknown>>> = hubs.map(() => [])
        for (let i = 0; i < hubs.length; i++) {
          await Effect.runPromise(hubs[i]!.startBackplane())
          await Effect.runPromise(
            hubs[i]!.subscribeSocket({
              channel: "feed.updates",
              socket: {
                socketId: `sock-${i}`,
                send: (env) => {
                  receivedByNode[i]!.push(env)
                }
              },
              ctx: createChannelSubscriptionContext({ socketId: `sock-${i}` })
            })
          )
        }

        for (let m = 0; m < messageCount; m++) {
          const senderIdx = m % nodeCount
          const receipt = await Effect.runPromise(
            hubs[senderIdx]!.broadcast({
              channel: "feed.updates",
              event: "item.pushed",
              payload: { seq: m, fromNode: senderIdx },
              ...(skipSenderSocket ? { exceptSocketId: `sock-${senderIdx}` } : {})
            })
          )
          expect(receipt.backplanePublished).toBe(true)
        }

        for (let i = 0; i < nodeCount; i++) {
          const sentBySelf = Math.floor((messageCount - 1 - i + nodeCount) / nodeCount)
          const expectedCount = skipSenderSocket ? messageCount - sentBySelf : messageCount
          expect(receivedByNode[i]!.length).toBe(expectedCount)
          const seqs = receivedByNode[i]!.map((e) => (e.payload as { seq: number }).seq)
          expect(new Set(seqs).size).toBe(expectedCount)
        }

        for (const h of hubs) {
          await Effect.runPromise(h.close())
        }
        cx.collect(`nodes=${nodeCount},skip=${skipSenderSocket}`)
      }
    )
  )

  it("delivers cross-replica broadcasts over live TCP Redis RESP2 PUBLISH/SUBSCRIBE with zero self-echo", async () => {
    const redisSrv = await startLoopbackRedisPubSubServer()
    try {
      const makeReplica = (nodeId: string) => {
        const registry = createChannelRegistry()
        registry.public("rooms.global")
        const backplane = createRedisPubSubBackplane({
          redis: { host: "127.0.0.1", port: redisSrv.port },
          channel: "effuse:test:cluster"
        })
        return createBroadcastHub({ registry, nodeId, backplane })
      }

      const hubA = makeReplica("replica-a")
      const hubB = makeReplica("replica-b")
      const gotA: Array<BroadcastEnvelope<unknown>> = []
      const gotB: Array<BroadcastEnvelope<unknown>> = []

      await Effect.runPromise(hubA.startBackplane())
      await Effect.runPromise(hubB.startBackplane())

      await Effect.runPromise(
        hubA.subscribeSocket({
          channel: "rooms.global",
          socket: { socketId: "sock-a", send: (e) => void gotA.push(e) },
          ctx: createChannelSubscriptionContext({ socketId: "sock-a" })
        })
      )
      await Effect.runPromise(
        hubB.subscribeSocket({
          channel: "rooms.global",
          socket: { socketId: "sock-b", send: (e) => void gotB.push(e) },
          ctx: createChannelSubscriptionContext({ socketId: "sock-b" })
        })
      )

      const receipt = await Effect.runPromise(
        hubA.broadcast({
          channel: "rooms.global",
          event: "message.created",
          payload: { text: "hello from A via Redis" }
        })
      )
      expect(receipt.backplanePublished).toBe(true)
      expect(gotA).toHaveLength(1)

      await waitUntil(() => gotB.length === 1)
      expect(gotB[0]?.event).toBe("message.created")
      expect(gotB[0]?.payload).toEqual({ text: "hello from A via Redis" })
      // Confirm zero self-echo back to replica A
      await new Promise((r) => setTimeout(r, 40))
      expect(gotA).toHaveLength(1)

      await Effect.runPromise(hubA.close())
      await Effect.runPromise(hubB.close())
    } finally {
      await redisSrv.close()
    }
  })

  it("delivers cross-replica broadcasts over live TCP PostgreSQL LISTEN/NOTIFY and rejects payloads > 8000 bytes", async () => {
    const pgSrv = await startLoopbackPgListenNotifyServer()
    try {
      const makeReplica = (nodeId: string) => {
        const registry = createChannelRegistry()
        registry.public("accounts.events")
        const backplane = createPostgresListenNotifyBackplane({
          postgres: { host: "127.0.0.1", port: pgSrv.port, user: "effuse", database: "effuse" },
          channel: "effuse_cluster_events"
        })
        return createBroadcastHub({ registry, nodeId, backplane })
      }

      const hubA = makeReplica("pg-node-a")
      const hubB = makeReplica("pg-node-b")
      const gotA: Array<BroadcastEnvelope<unknown>> = []
      const gotB: Array<BroadcastEnvelope<unknown>> = []

      await Effect.runPromise(hubA.startBackplane())
      await Effect.runPromise(hubB.startBackplane())

      await Effect.runPromise(
        hubA.subscribeSocket({
          channel: "accounts.events",
          socket: { socketId: "sock-pg-a", send: (e) => void gotA.push(e) },
          ctx: createChannelSubscriptionContext({ socketId: "sock-pg-a" })
        })
      )
      await Effect.runPromise(
        hubB.subscribeSocket({
          channel: "accounts.events",
          socket: { socketId: "sock-pg-b", send: (e) => void gotB.push(e) },
          ctx: createChannelSubscriptionContext({ socketId: "sock-pg-b" })
        })
      )

      const receipt = await Effect.runPromise(
        hubA.broadcast({
          channel: "accounts.events",
          event: "credits.updated",
          payload: { balanceUsdMicros: 9_500_000 }
        })
      )
      expect(receipt.backplanePublished).toBe(true)
      expect(gotA).toHaveLength(1)

      await waitUntil(() => gotB.length === 1)
      expect(gotB[0]?.event).toBe("credits.updated")
      expect(gotB[0]?.payload).toEqual({ balanceUsdMicros: 9_500_000 })
      await new Promise((r) => setTimeout(r, 40))
      expect(gotA).toHaveLength(1)

      // Oversized payload > 8000 bytes fails closed with BroadcastError("sink_delivery_failed")
      const oversizeRes = await Effect.runPromise(
        Effect.result(
          hubA.broadcast({
            channel: "accounts.events",
            event: "credits.updated",
            payload: { blob: "x".repeat(PG_NOTIFY_MAX_PAYLOAD_BYTES + 200) }
          })
        )
      )
      expect(Result.isFailure(oversizeRes)).toBe(true)
      if (Result.isFailure(oversizeRes)) {
        expect(oversizeRes.failure).toBeInstanceOf(BroadcastError)
        expect(oversizeRes.failure.code).toBe("sink_delivery_failed")
        expect(oversizeRes.failure.status).toBe(413)
      }

      await Effect.runPromise(hubA.close())
      await Effect.runPromise(hubB.close())
    } finally {
      await pgSrv.close()
    }
  })
})
