/**
 * Zero-External-Dependency RFC 6455 WebSocket Server Transport for Effuse Realtime
 * (`@openagentsinc/server-core/server/websocket`, `#15111`).
 *
 * Built strictly on Node 24 stdlib (`node:crypto`, `node:http`, `node:net`) + `effect`:
 * - Enforces `runPreUpgradeMiddleware` BEFORE `101 Switching Protocols` (rejected peers allocate 0 slots).
 * - Decodes masked client frames (rejects unmasked client frames with close code `1002`),
 *   supports 7/16/64-bit lengths & fragmented continuation frames, enforces `maxFrameBytes` (`1009`),
 *   auto-replies `Ping -> Pong`, and sends `1001 Going Away` on graceful shutdown.
 * - Routes JSON realtime frames to `BroadcastHub` (`subscribe` / `unsubscribe`) and
 *   `LiveQueryEngine` (`live_query.subscribe` / `live_query.unsubscribe`).
 */
import * as crypto from "node:crypto"
import type * as http from "node:http"
import type * as net from "node:net"
import { Effect, Result } from "effect"
import {
  createChannelSubscriptionContext,
  runPreUpgradeMiddleware,
  type BroadcastHub,
  type PreUpgradeMiddleware,
  type PreUpgradeRequest
} from "./broadcast.js"
import type { LiveQueryEngine } from "./liveQuery.js"

export const WS_RFC6455_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11" as const
export const DEFAULT_WS_REALTIME_PATH = "/_effuse/ws" as const
export const DEFAULT_WS_MAX_FRAME_BYTES = 65_536

export const WS_OPCODE_CONTINUATION = 0x0 as const
export const WS_OPCODE_TEXT = 0x1 as const
export const WS_OPCODE_BINARY = 0x2 as const
export const WS_OPCODE_CLOSE = 0x8 as const
export const WS_OPCODE_PING = 0x9 as const
export const WS_OPCODE_PONG = 0xa as const

export interface DecodedWebSocketFrame {
  readonly fin: boolean
  readonly opcode: number
  readonly masked: boolean
  readonly payload: Buffer
}

export interface DecodeWebSocketFramesResult {
  readonly frames: ReadonlyArray<DecodedWebSocketFrame>
  readonly remaining: Buffer
  readonly protocolError?: { readonly closeCode: 1002 | 1009; readonly reason: string } | undefined
}

export function computeWebSocketAcceptKey(secWebSocketKey: string): string {
  return crypto
    .createHash("sha1")
    .update(`${secWebSocketKey.trim()}${WS_RFC6455_GUID}`, "utf8")
    .digest("base64")
}

export function encodeWebSocketFrame(options: {
  readonly opcode: number
  readonly payload: Buffer | Uint8Array | string
  readonly fin?: boolean | undefined
  readonly mask?: boolean | undefined
}): Buffer {
  const payloadBuf =
    typeof options.payload === "string"
      ? Buffer.from(options.payload, "utf8")
      : Buffer.from(options.payload.buffer, options.payload.byteOffset, options.payload.byteLength)
  const finBit = options.fin === false ? 0x00 : 0x80
  const maskBit = options.mask === true ? 0x80 : 0x00
  const len = payloadBuf.length

  let header: Buffer
  if (len <= 125) {
    header = Buffer.allocUnsafe(2)
    header[0] = finBit | (options.opcode & 0x0f)
    header[1] = maskBit | len
  } else if (len <= 65_535) {
    header = Buffer.allocUnsafe(4)
    header[0] = finBit | (options.opcode & 0x0f)
    header[1] = maskBit | 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.allocUnsafe(10)
    header[0] = finBit | (options.opcode & 0x0f)
    header[1] = maskBit | 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }

  if (options.mask === true) {
    const maskKey = crypto.randomBytes(4)
    const maskedPayload = Buffer.allocUnsafe(len)
    for (let i = 0; i < len; i++) {
      maskedPayload[i] = (payloadBuf[i] ?? 0) ^ (maskKey[i & 3] ?? 0)
    }
    return Buffer.concat([header, maskKey, maskedPayload])
  }

  return Buffer.concat([header, payloadBuf])
}

export function encodeWebSocketCloseFrame(code = 1000, reason = ""): Buffer {
  const reasonBuf = Buffer.from(reason, "utf8").subarray(0, 123)
  const body = Buffer.allocUnsafe(2 + reasonBuf.length)
  body.writeUInt16BE(code, 0)
  reasonBuf.copy(body, 2)
  return encodeWebSocketFrame({ opcode: WS_OPCODE_CLOSE, payload: body })
}

export function decodeWebSocketFrames(
  buffer: Buffer,
  options: {
    readonly requireMasked?: boolean | undefined
    readonly maxFrameBytes?: number | undefined
  } = {}
): DecodeWebSocketFramesResult {
  const requireMasked = options.requireMasked !== false
  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_WS_MAX_FRAME_BYTES
  const frames: Array<DecodedWebSocketFrame> = []
  let offset = 0

  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset]!
    const b1 = buffer[offset + 1]!
    const fin = (b0 & 0x80) !== 0
    const rsv = b0 & 0x70
    if (rsv !== 0) {
      return {
        frames,
        remaining: Buffer.alloc(0),
        protocolError: { closeCode: 1002, reason: "Non-zero RSV bits without negotiated extension." }
      }
    }
    const opcode = b0 & 0x0f
    const masked = (b1 & 0x80) !== 0
    if (requireMasked && !masked) {
      return {
        frames,
        remaining: Buffer.alloc(0),
        protocolError: { closeCode: 1002, reason: "Client frames MUST be masked (RFC 6455 §5.1)." }
      }
    }

    let payloadLen = b1 & 0x7f
    let headerLen = 2
    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break
      payloadLen = buffer.readUInt16BE(offset + 2)
      headerLen = 4
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break
      const bigLen = buffer.readBigUInt64BE(offset + 2)
      if (bigLen > BigInt(maxFrameBytes) || bigLen > BigInt(Number.MAX_SAFE_INTEGER)) {
        return {
          frames,
          remaining: Buffer.alloc(0),
          protocolError: {
            closeCode: 1009,
            reason: `WebSocket frame exceeds maxFrameBytes (${maxFrameBytes}).`
          }
        }
      }
      payloadLen = Number(bigLen)
      headerLen = 10
    }

    if (payloadLen > maxFrameBytes) {
      return {
        frames,
        remaining: Buffer.alloc(0),
        protocolError: {
          closeCode: 1009,
          reason: `WebSocket frame length ${payloadLen} exceeds maxFrameBytes (${maxFrameBytes}).`
        }
      }
    }

    const maskKeyLen = masked ? 4 : 0
    const totalFrameBytes = headerLen + maskKeyLen + payloadLen
    if (offset + totalFrameBytes > buffer.length) break

    const payloadStart = offset + headerLen + maskKeyLen
    let payload: Buffer
    if (masked) {
      const maskStart = offset + headerLen
      const m0 = buffer[maskStart]!
      const m1 = buffer[maskStart + 1]!
      const m2 = buffer[maskStart + 2]!
      const m3 = buffer[maskStart + 3]!
      const key = [m0, m1, m2, m3] as const
      payload = Buffer.allocUnsafe(payloadLen)
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buffer[payloadStart + i]! ^ key[i & 3]!
      }
    } else {
      payload = Buffer.from(buffer.subarray(payloadStart, payloadStart + payloadLen))
    }

    frames.push({ fin, opcode, masked, payload })
    offset += totalFrameBytes
  }

  return {
    frames,
    remaining: offset === 0 ? buffer : buffer.subarray(offset)
  }
}

function writeHttpUpgradeRejection(
  socket: net.Socket,
  status: number,
  reason: string,
  extraHeaders: Readonly<Record<string, string>> = {}
): void {
  const statusText =
    status === 400
      ? "Bad Request"
      : status === 401
        ? "Unauthorized"
        : status === 403
          ? "Forbidden"
          : status === 404
            ? "Not Found"
            : status === 429
              ? "Too Many Requests"
              : "Upgrade Rejected"
  const body = JSON.stringify({ error: reason })
  const lines = [
    `HTTP/1.1 ${status} ${statusText}`,
    "Content-Type: application/json; charset=utf-8",
    `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
    "Connection: close"
  ]
  for (const [k, v] of Object.entries(extraHeaders)) {
    lines.push(`${k}: ${v}`)
  }
  lines.push("", body)
  try {
    socket.end(lines.join("\r\n"))
  } catch {
    socket.destroy()
  }
}

export interface AttachEffuseWebSocketServerOptions {
  readonly server: http.Server
  readonly hub: BroadcastHub
  readonly liveQueryEngine?: LiveQueryEngine | undefined
  readonly path?: string | undefined
  readonly preUpgradeMiddleware?: ReadonlyArray<PreUpgradeMiddleware> | undefined
  readonly maxFrameBytes?: number | undefined
}

export interface AttachedEffuseWebSocketServer {
  readonly path: string
  readonly activeConnectionCount: () => number
  readonly closeAll: (code?: number, reason?: string) => Promise<void>
}

interface ManagedWsConnection {
  readonly socketId: string
  readonly socket: net.Socket
  readonly sendJson: (obj: unknown) => void
  readonly close: (code?: number, reason?: string) => void
}

export function attachEffuseWebSocketServer(
  options: AttachEffuseWebSocketServerOptions
): AttachedEffuseWebSocketServer {
  const wsPath = options.path?.trim() || DEFAULT_WS_REALTIME_PATH
  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_WS_MAX_FRAME_BYTES
  const middlewares = options.preUpgradeMiddleware ?? []
  const connections = new Map<string, ManagedWsConnection>()

  const onUpgrade = (req: http.IncomingMessage, socket: net.Socket, head: Buffer): void => {
    const rawUrl = req.url ?? "/"
    let pathname = rawUrl
    try {
      pathname = new URL(rawUrl, `http://${req.headers.host ?? "localhost"}`).pathname
    } catch {
      pathname = rawUrl.split("?")[0] ?? "/"
    }
    if (pathname !== wsPath) {
      return
    }

    const upgradeHdr = String(req.headers["upgrade"] ?? "").toLowerCase()
    const wsKey = String(req.headers["sec-websocket-key"] ?? "").trim()
    const wsVer = String(req.headers["sec-websocket-version"] ?? "").trim()
    if (upgradeHdr !== "websocket" || wsKey.length === 0 || wsVer !== "13") {
      writeHttpUpgradeRejection(socket, 400, "Invalid RFC 6455 WebSocket upgrade headers.")
      return
    }

    const flatHeaders: Record<string, string | undefined> = {}
    for (const [hk, hv] of Object.entries(req.headers)) {
      flatHeaders[hk.toLowerCase()] = Array.isArray(hv) ? hv.join(", ") : hv
    }

    const preReq: PreUpgradeRequest = {
      transport: "websocket",
      path: pathname,
      origin: flatHeaders["origin"],
      host: flatHeaders["host"],
      clientIp: socket.remoteAddress ?? "127.0.0.1",
      headers: flatHeaders
    }

    void Effect.runPromise(runPreUpgradeMiddleware(preReq, middlewares)).then((outcome) => {
      if (socket.destroyed) return
      if (!outcome.allowed) {
        writeHttpUpgradeRejection(socket, outcome.status, outcome.reason, outcome.responseHeaders)
        return
      }

      const acceptKey = computeWebSocketAcceptKey(wsKey)
      const handshake = [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${acceptKey}`,
        "",
        ""
      ].join("\r\n")
      socket.setNoDelay(true)
      socket.write(handshake)

      const socketId = `ws_${crypto.randomUUID()}`
      let closed = false
      let recvBuf: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0)
      let fragOpcode: number | null = null
      let fragChunks: Array<Buffer> = []
      let fragBytes = 0

      const sendRawFrame = (frame: Buffer): void => {
        if (closed || socket.destroyed) return
        try {
          socket.write(frame)
        } catch {
          cleanup()
        }
      }

      const sendJson = (obj: unknown): void => {
        sendRawFrame(encodeWebSocketFrame({ opcode: WS_OPCODE_TEXT, payload: JSON.stringify(obj) }))
      }

      const cleanup = (): void => {
        if (closed) return
        closed = true
        connections.delete(socketId)
        options.hub.unsubscribeSocketFromAll(socketId)
        options.liveQueryEngine?.unsubscribeAllForSocket(socketId)
      }

      const closeConn = (code = 1000, reason = ""): void => {
        if (closed) return
        sendRawFrame(encodeWebSocketCloseFrame(code, reason))
        cleanup()
        try {
          socket.end()
        } catch {
          socket.destroy()
        }
      }

      const conn: ManagedWsConnection = {
        socketId,
        socket,
        sendJson,
        close: closeConn
      }
      connections.set(socketId, conn)

      const subCtx = createChannelSubscriptionContext({
        socketId,
        actor: outcome.request.actor,
        headers: outcome.request.headers,
        clientIp: outcome.request.clientIp,
        metadata: outcome.metadata
      })

      const handleClientMessage = (rawText: string): void => {
        let parsed: Record<string, unknown>
        try {
          const val = JSON.parse(rawText) as unknown
          if (!val || typeof val !== "object" || Array.isArray(val)) {
            sendJson({ type: "error", code: "invalid_frame", message: "Frame must be a JSON object." })
            return
          }
          parsed = val as Record<string, unknown>
        } catch {
          sendJson({ type: "error", code: "invalid_json", message: "Frame payload is not valid JSON." })
          return
        }

        const msgType = typeof parsed["type"] === "string" ? parsed["type"] : ""

        if (msgType === "ping") {
          sendJson({ type: "pong" })
          return
        }

        if (msgType === "subscribe") {
          const channel = typeof parsed["channel"] === "string" ? parsed["channel"] : ""
          const rawChannelData =
            parsed["channelData"] !== undefined
              ? typeof parsed["channelData"] === "string"
                ? parsed["channelData"]
                : JSON.stringify(parsed["channelData"])
              : undefined
          void Effect.runPromise(
            Effect.result(
              options.hub.subscribeSocket({
                channel,
                socket: {
                  socketId,
                  send: (envelope) => {
                    sendJson({
                      type: "event",
                      channel: envelope.channel,
                      event: envelope.event,
                      payload: envelope.payload,
                      sentAtIso: envelope.sentAtIso
                    })
                  }
                },
                ctx: subCtx,
                rawChannelData
              })
            )
          ).then((res) => {
            if (closed) return
            if (Result.isSuccess(res)) {
              sendJson({
                type: "subscribed",
                channel,
                kind: res.success.kind,
                socketId,
                ...(res.success.kind === "presence"
                  ? { members: options.hub.presenceMembers(channel) }
                  : {})
              })
            } else {
              sendJson({
                type: "error",
                code: res.failure.code,
                channel,
                message: res.failure.message
              })
            }
          })
          return
        }

        if (msgType === "unsubscribe") {
          const channel = typeof parsed["channel"] === "string" ? parsed["channel"] : ""
          if (channel.length > 0) {
            options.hub.unsubscribeSocket(channel, socketId)
          }
          sendJson({ type: "unsubscribed", channel })
          return
        }

        if (msgType === "live_query.subscribe") {
          const subscriptionId =
            typeof parsed["subscriptionId"] === "string" ? parsed["subscriptionId"] : ""
          const queryName = typeof parsed["query"] === "string" ? parsed["query"] : ""
          const lastKnownDigest =
            typeof parsed["lastKnownDigest"] === "string" &&
            parsed["lastKnownDigest"].trim().length > 0
              ? parsed["lastKnownDigest"].trim()
              : undefined
          if (!options.liveQueryEngine) {
            sendJson({
              type: "live_query.error",
              subscriptionId,
              query: queryName,
              code: "query_not_registered",
              message: "LiveQuery engine is not configured on this server."
            })
            return
          }
          void Effect.runPromise(
            Effect.result(
              options.liveQueryEngine.subscribe({
                socketId,
                subscriptionId,
                queryName,
                rawArgs: parsed["args"],
                ...(lastKnownDigest !== undefined ? { lastKnownDigest } : {}),
                ctx: {
                  socketId,
                  actor: outcome.request.actor,
                  headers: outcome.request.headers,
                  clientIp: outcome.request.clientIp,
                  metadata: outcome.metadata
                },
                sendSnapshot: (snapshot) => {
                  sendJson({
                    type: "live_query.snapshot",
                    ...snapshot
                  })
                },
                sendUnchanged: (ack) => {
                  sendJson({
                    type: "live_query.unchanged",
                    ...ack
                  })
                },
                sendError: (err) => {
                  sendJson({
                    type: "live_query.error",
                    subscriptionId,
                    query: err.query,
                    code: err.code,
                    message: err.message
                  })
                }
              })
            )
          ).then((res) => {
            if (closed) return
            if (Result.isFailure(res)) {
              sendJson({
                type: "live_query.error",
                subscriptionId,
                query: res.failure.query,
                code: res.failure.code,
                message: res.failure.message
              })
            }
          })
          return
        }

        if (msgType === "live_query.unsubscribe") {
          const subscriptionId =
            typeof parsed["subscriptionId"] === "string" ? parsed["subscriptionId"] : ""
          if (subscriptionId.length > 0) {
            options.liveQueryEngine?.unsubscribe(socketId, subscriptionId)
          }
          sendJson({ type: "live_query.unsubscribed", subscriptionId })
          return
        }

        sendJson({
          type: "error",
          code: "unknown_message_type",
          message: `Unsupported realtime frame type "${msgType}".`
        })
      }

      const processRecvBuffer = (): void => {
        if (closed || recvBuf.length === 0) return
        const decoded = decodeWebSocketFrames(recvBuf, {
          requireMasked: true,
          maxFrameBytes
        })
        recvBuf = decoded.remaining

        for (const frame of decoded.frames) {
          if (closed) return
          if (frame.opcode === WS_OPCODE_CLOSE) {
            closeConn(1000, "")
            return
          }
          if (frame.opcode === WS_OPCODE_PING) {
            sendRawFrame(encodeWebSocketFrame({ opcode: WS_OPCODE_PONG, payload: frame.payload }))
            continue
          }
          if (frame.opcode === WS_OPCODE_PONG) {
            continue
          }
          if (frame.opcode === WS_OPCODE_TEXT || frame.opcode === WS_OPCODE_BINARY) {
            if (frame.fin) {
              fragOpcode = null
              fragChunks = []
              fragBytes = 0
              if (frame.opcode === WS_OPCODE_TEXT) {
                handleClientMessage(frame.payload.toString("utf8"))
              }
            } else {
              fragOpcode = frame.opcode
              fragChunks = [frame.payload]
              fragBytes = frame.payload.length
            }
            continue
          }
          if (frame.opcode === WS_OPCODE_CONTINUATION) {
            if (fragOpcode === null) {
              closeConn(1002, "Unexpected continuation frame.")
              return
            }
            fragBytes += frame.payload.length
            if (fragBytes > maxFrameBytes) {
              closeConn(1009, "Fragmented message exceeds maxFrameBytes.")
              return
            }
            fragChunks.push(frame.payload)
            if (frame.fin) {
              const combined = Buffer.concat(fragChunks)
              const completedOpcode = fragOpcode
              fragOpcode = null
              fragChunks = []
              fragBytes = 0
              if (completedOpcode === WS_OPCODE_TEXT) {
                handleClientMessage(combined.toString("utf8"))
              }
            }
            continue
          }
          closeConn(1002, `Unsupported WebSocket opcode 0x${frame.opcode.toString(16)}.`)
          return
        }

        if (decoded.protocolError) {
          closeConn(decoded.protocolError.closeCode, decoded.protocolError.reason)
        }
      }

      socket.on("data", (chunk: Buffer) => {
        recvBuf = recvBuf.length === 0 ? chunk : Buffer.concat([recvBuf, chunk])
        processRecvBuffer()
      })
      socket.on("close", cleanup)
      socket.on("error", cleanup)

      sendJson({ type: "connected", socketId })
      if (recvBuf.length > 0) {
        processRecvBuffer()
      }
    })
  }

  options.server.on("upgrade", onUpgrade)

  return {
    path: wsPath,
    activeConnectionCount: () => connections.size,
    closeAll: async (code = 1001, reason = "Server shutting down") => {
      options.server.off("upgrade", onUpgrade)
      for (const conn of [...connections.values()]) {
        conn.close(code, reason)
      }
      connections.clear()
    }
  }
}
