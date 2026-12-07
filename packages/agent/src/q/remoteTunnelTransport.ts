// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — client E2EE cloud GPU tunnel transport #14412 Wave C2)
/**
 * Client-Side 2-Phase Claim-and-Pin E2EE Inference Tunnel Transport (`remoteTunnelTransport.ts`).
 *
 * Byte-compatible with `apps/daemon/infer-tunnel-relay.coax` and `apps/daemon/host-tunnel.coax`:
 *   - Decodes & validates single-use `oat1_<base64url(json)>` invites.
 *   - Connects outbound `ws://`/`wss://` to `/v1/tunnel/client?sid=<32-hex>`.
 *   - Phase 1 (One-Shot Claim-and-Pin): sends 97-byte `CLAIM_REQ (0x10)` authenticated with
 *     `HMAC-SHA256(claim_secret, ...)`, verifies 33-byte `CLAIM_OK (0x11)`, derives directional
 *     `ChaCha20-Poly1305` keys via RFC 7748 `X25519` + RFC 5869 `HKDF-SHA256`, and immediately
 *     zeroizes the ephemeral claim secret from memory.
 *   - Phase 2 (Multiplexed E2EE Binary Streams): frames `REQ_HEAD (0x01)`, `REQ_BODY (0x02)`,
 *     `RESP_HEAD (0x03)`, unbuffered streaming `RESP_BODY (0x04)`, out-of-band `< 30 ms`
 *     `CANCEL_STREAM (0x05)`, `15 s` `PING/PONG (0x06/0x07)`, and `HOST_TELEMETRY (0x08)`.
 *   - Exposes both an in-process `fetchImpl` AND an optional loopback authenticated bridge
 *     (`127.0.0.1:0` + per-session 256-bit `x-oa-bridge-token`) so standard HTTP clients
 *     including `@opencode/sdk/effect` stream natively over the E2EE tunnel.
 */
import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import {
  decodeCloudTunnelInvite,
  makeE2eeTunnelVirtualOrigin,
  type QCloudAttestationKind,
  type QCloudTunnelInvite
} from "@openagentsinc/shared/agent-q-routing.ts"

const HTUN_MSG_CLAIM_REQ = 0x10
const HTUN_MSG_CLAIM_OK = 0x11
const HTUN_MSG_CLAIM_ERR = 0x12
const HTUN_MSG_DATA = 0x20

const HTUN_FT_REQ_HEAD = 0x01
const HTUN_FT_REQ_BODY = 0x02
const HTUN_FT_RESP_HEAD = 0x03
const HTUN_FT_RESP_BODY = 0x04
const HTUN_FT_CANCEL_STREAM = 0x05
const HTUN_FT_PING = 0x06
const HTUN_FT_PONG = 0x07
const HTUN_FT_HOST_TELEMETRY = 0x08

const HTUN_FLAG_END_STREAM = 0x01
const HTUN_REQ_CHUNK_BYTES = 16_384
const HTUN_KEEPALIVE_MS = 15_000

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex")

export interface RemoteTunnelHostTelemetry {
  readonly hostId: string
  readonly label: string
  readonly state: string
  readonly backend: "cuda" | "metal" | "unknown"
  readonly gpuName?: string | undefined
  readonly vramTotalGb?: number | undefined
  readonly vramFreeGb?: number | undefined
  readonly contextTokens?: number | undefined
  readonly mtpReady?: boolean | undefined
  readonly visionReady?: boolean | undefined
  readonly zdr: boolean
  readonly attestationKind: QCloudAttestationKind
  readonly raw: Record<string, unknown>
}

export interface ConnectRemoteTunnelOptions {
  readonly devicePubkeyHex?: string | undefined
  readonly allowLoopbackRelay?: boolean | undefined
  readonly handshakeTimeoutMs?: number | undefined
  readonly keepaliveMs?: number | undefined
  readonly onTelemetry?: ((telemetry: RemoteTunnelHostTelemetry) => void) | undefined
  readonly onClose?: ((reason: string) => void) | undefined
}

interface ActiveStreamState {
  readonly streamId: number
  readonly requestId?: string | undefined
  resolveHead: (resp: Response) => void
  rejectHead: (err: Error) => void
  headResolved: boolean
  controller: ReadableStreamDefaultController<Uint8Array> | null
  bufferedChunks: Array<Uint8Array>
  ended: boolean
  errored: Error | null
}

const toRelayWsUrl = (relayOrigin: string, sessionId: string): string => {
  const clean = relayOrigin.trim().replace(/\/+$/, "")
  if (clean.startsWith("https://")) {
    return `wss://${clean.slice("https://".length)}/v1/tunnel/client?sid=${sessionId}`
  }
  if (clean.startsWith("http://")) {
    return `ws://${clean.slice("http://".length)}/v1/tunnel/client?sid=${sessionId}`
  }
  throw new Error(`Unsupported tunnel relay scheme: ${relayOrigin}`)
}

const parseHostTelemetry = (
  rawJson: Record<string, unknown>,
  invite: QCloudTunnelInvite
): RemoteTunnelHostTelemetry => {
  const backendRaw = typeof rawJson["backend"] === "string" ? rawJson["backend"].toLowerCase() : ""
  const backend: "cuda" | "metal" | "unknown" =
    backendRaw === "cuda" ? "cuda" : backendRaw === "metal" ? "metal" : "unknown"
  const models = Array.isArray(rawJson["models"]) ? rawJson["models"] : []
  const firstModel =
    models.length > 0 && typeof models[0] === "object" && models[0] !== null
      ? (models[0] as Record<string, unknown>)
      : null
  const attRaw =
    typeof rawJson["attestationKind"] === "string"
      ? rawJson["attestationKind"]
      : invite.att ?? "none"
  const attestationKind: QCloudAttestationKind =
    attRaw === "tdx" || attRaw === "sev_snp" || attRaw === "nvidia_cc" ? attRaw : "none"
  return {
    hostId: typeof rawJson["hostId"] === "string" && rawJson["hostId"].length > 0 ? rawJson["hostId"] : invite.h,
    label:
      typeof rawJson["label"] === "string" && rawJson["label"].length > 0
        ? rawJson["label"]
        : invite.label ?? "Cloud GPU",
    state: typeof rawJson["state"] === "string" ? rawJson["state"] : "ready",
    backend,
    ...(typeof rawJson["gpuName"] === "string" && rawJson["gpuName"].length > 0
      ? { gpuName: rawJson["gpuName"] }
      : {}),
    ...(typeof rawJson["vramTotalGb"] === "number" ? { vramTotalGb: rawJson["vramTotalGb"] } : {}),
    ...(typeof rawJson["vramFreeGb"] === "number" ? { vramFreeGb: rawJson["vramFreeGb"] } : {}),
    ...(typeof firstModel?.["contextTokens"] === "number"
      ? { contextTokens: firstModel["contextTokens"] as number }
      : {}),
    ...(typeof firstModel?.["mtpReady"] === "boolean" ? { mtpReady: firstModel["mtpReady"] as boolean } : {}),
    ...(typeof firstModel?.["visionReady"] === "boolean"
      ? { visionReady: firstModel["visionReady"] as boolean }
      : {}),
    zdr: typeof rawJson["zdr"] === "boolean" ? rawJson["zdr"] : invite.zdr === true,
    attestationKind,
    raw: rawJson
  }
}

export class RemoteTunnelTransport {
  readonly sessionId: string
  readonly relayOrigin: string
  readonly virtualOrigin: string
  readonly hostPubkeyHex: string
  readonly devicePubkeyHex: string
  private readonly ws: WebSocket
  private readonly c2hKey: Buffer
  private readonly h2cKey: Buffer
  private readonly onTelemetry?: ((telemetry: RemoteTunnelHostTelemetry) => void) | undefined
  private readonly onClose?: ((reason: string) => void) | undefined
  private txSeq = 0n
  private lastRxSeq = 0n
  private nextStreamId = 1
  private closed = false
  private telemetry: RemoteTunnelHostTelemetry
  private readonly streams = new Map<number, ActiveStreamState>()
  private readonly streamIdByRequestId = new Map<string, number>()
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null
  private lastPongAtMs = Date.now()
  private bridgeServer: http.Server | null = null
  private bridgeBaseUrl: string | null = null
  private bridgeToken: string | null = null

  private constructor(init: {
    readonly invite: QCloudTunnelInvite
    readonly devicePubkeyHex: string
    readonly ws: WebSocket
    readonly c2hKey: Buffer
    readonly h2cKey: Buffer
    readonly telemetry: RemoteTunnelHostTelemetry
    readonly keepaliveMs: number
    readonly onTelemetry?: ((telemetry: RemoteTunnelHostTelemetry) => void) | undefined
    readonly onClose?: ((reason: string) => void) | undefined
  }) {
    this.sessionId = init.invite.s
    this.relayOrigin = init.invite.r
    this.virtualOrigin = makeE2eeTunnelVirtualOrigin(init.invite.s)
    this.hostPubkeyHex = init.invite.h
    this.devicePubkeyHex = init.devicePubkeyHex
    this.ws = init.ws
    this.c2hKey = init.c2hKey
    this.h2cKey = init.h2cKey
    this.telemetry = init.telemetry
    this.onTelemetry = init.onTelemetry
    this.onClose = init.onClose

    this.ws.addEventListener("message", (ev) => {
      const buf = Buffer.from(ev.data as ArrayBuffer)
      this.handleEncryptedWireFrame(buf, init.invite)
    })
    this.ws.addEventListener("close", () => {
      this.handleTransportClosed("tunnel_closed")
    })
    this.ws.addEventListener("error", () => {
      this.handleTransportClosed("tunnel_error")
    })

    if (init.keepaliveMs > 0) {
      this.keepaliveTimer = setInterval(() => {
        if (this.closed) return
        try {
          const ts = Buffer.alloc(8)
          ts.writeBigUInt64BE(BigInt(Date.now()), 0)
          this.sendEncryptedFrame(0, HTUN_FT_PING, 0, ts)
        } catch {
          this.handleTransportClosed("keepalive_send_failed")
        }
      }, init.keepaliveMs)
      this.keepaliveTimer.unref?.()
    }
  }

  static async connect(
    oat1Invite: string,
    opts: ConnectRemoteTunnelOptions = {}
  ): Promise<RemoteTunnelTransport> {
    const invite = decodeCloudTunnelInvite(oat1Invite, {
      allowLoopbackRelay: opts.allowLoopbackRelay
    })
    if (invite.exp <= Date.now()) {
      throw new Error("Cloud GPU tunnel invite has expired.")
    }
    const devicePubkeyHex =
      opts.devicePubkeyHex && /^[0-9a-f]{64}$/i.test(opts.devicePubkeyHex)
        ? opts.devicePubkeyHex.toLowerCase()
        : crypto.randomBytes(32).toString("hex")

    const wsUrl = toRelayWsUrl(invite.r, invite.s)
    const timeoutMs = Math.max(1_000, opts.handshakeTimeoutMs ?? 10_000)

    const ws = new WebSocket(wsUrl)
    ws.binaryType = "arraybuffer"

    const pendingMessages: Array<Buffer> = []
    let nextWaiter: ((buf: Buffer) => void) | null = null
    let nextRejecter: ((err: Error) => void) | null = null

    const onHandshakeMessage = (ev: MessageEvent) => {
      const buf = Buffer.from(ev.data as ArrayBuffer)
      if (nextWaiter) {
        const w = nextWaiter
        nextWaiter = null
        nextRejecter = null
        w(buf)
      } else {
        pendingMessages.push(buf)
      }
    }
    const onHandshakeClose = () => {
      if (nextRejecter) {
        const r = nextRejecter
        nextWaiter = null
        nextRejecter = null
        r(new Error("Cloud GPU tunnel closed during Phase-1 Claim-and-Pin handshake (invite may already be claimed)."))
      }
    }
    ws.addEventListener("message", onHandshakeMessage)
    ws.addEventListener("close", onHandshakeClose)

    const waitNextMessage = (ms: number): Promise<Buffer> =>
      new Promise<Buffer>((resolve, reject) => {
        if (pendingMessages.length > 0) {
          resolve(pendingMessages.shift()!)
          return
        }
        const timer = setTimeout(() => {
          nextWaiter = null
          nextRejecter = null
          reject(new Error("Timed out waiting for Cloud GPU tunnel handshake reply."))
        }, ms)
        nextWaiter = (buf) => {
          clearTimeout(timer)
          resolve(buf)
        }
        nextRejecter = (err) => {
          clearTimeout(timer)
          reject(err)
        }
      })

    const claimSecret = Buffer.from(invite.k, "hex")
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out connecting to tunnel relay ${invite.r}.`))
        }, timeoutMs)
        ws.addEventListener(
          "open",
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true }
        )
        ws.addEventListener(
          "error",
          () => {
            clearTimeout(timer)
            reject(new Error(`Failed to connect to tunnel relay ${invite.r} (already claimed or unreachable).`))
          },
          { once: true }
        )
      })

      const sidBytes = Buffer.from(invite.s, "ascii")
      const hostPk = Buffer.from(invite.h, "hex")
      const clientDevicePk = Buffer.from(devicePubkeyHex, "hex")
      const ephPair = crypto.generateKeyPairSync("x25519")
      const clientEphPk = ephPair.publicKey.export({ format: "der", type: "spki" }).subarray(12)

      const claimMac = crypto
        .createHmac("sha256", claimSecret)
        .update(
          Buffer.concat([
            Buffer.from("oa-infer-tunnel-v1:claim:", "ascii"),
            sidBytes,
            hostPk,
            clientDevicePk,
            clientEphPk
          ])
        )
        .digest()

      ws.send(Buffer.concat([Buffer.from([HTUN_MSG_CLAIM_REQ]), clientDevicePk, clientEphPk, claimMac]))

      const claimReply = await waitNextMessage(timeoutMs)
      if (claimReply.length >= 1 && claimReply[0] === HTUN_MSG_CLAIM_ERR) {
        throw new Error("Cloud GPU host rejected Phase-1 claim (invalid or expired invite).")
      }
      if (claimReply.length !== 33 || claimReply[0] !== HTUN_MSG_CLAIM_OK) {
        throw new Error(`Malformed Phase-1 CLAIM_OK frame (${claimReply.length} bytes).`)
      }

      const hostPubKey = crypto.createPublicKey({
        key: Buffer.concat([X25519_SPKI_PREFIX, hostPk]),
        format: "der",
        type: "spki"
      })
      const sharedSecret = crypto.diffieHellman({
        privateKey: ephPair.privateKey,
        publicKey: hostPubKey
      })
      const info = Buffer.concat([
        Buffer.from("oa-infer-tunnel-v1:keys:", "ascii"),
        sidBytes,
        hostPk,
        clientDevicePk,
        clientEphPk
      ])
      const okm = Buffer.from(crypto.hkdfSync("sha256", sharedSecret, claimSecret, info, 64))
      const c2hKey = Buffer.from(okm.subarray(0, 32))
      const h2cKey = Buffer.from(okm.subarray(32, 64))
      sharedSecret.fill(0)
      okm.fill(0)

      const expectedConfirm = crypto
        .createHmac("sha256", h2cKey)
        .update(
          Buffer.concat([
            Buffer.from("oa-infer-tunnel-v1:confirm:", "ascii"),
            sidBytes,
            hostPk,
            clientDevicePk
          ])
        )
        .digest()
      if (!crypto.timingSafeEqual(claimReply.subarray(1, 33), expectedConfirm)) {
        throw new Error("Cloud GPU host identity verification failed (CLAIM_OK MAC mismatch).")
      }

      // Immediately zeroize one-time claim secret from memory!
      claimSecret.fill(0)

      // Wait briefly for initial encrypted HOST_TELEMETRY (0x08) frame
      let initialTelemetry = parseHostTelemetry({}, invite)
      let initialRxSeq = 0n
      try {
        const firstData = await waitNextMessage(Math.min(3_000, timeoutMs))
        if (firstData.length >= 35 && firstData[0] === HTUN_MSG_DATA) {
          const seq = firstData.readBigUInt64BE(1)
          const aad = firstData.subarray(0, 9)
          const nonce = Buffer.alloc(12)
          nonce.writeBigUInt64BE(seq, 4)
          const ct = firstData.subarray(9, firstData.length - 16)
          const tag = firstData.subarray(firstData.length - 16)
          const decipher = crypto.createDecipheriv("chacha20-poly1305", h2cKey, nonce, {
            authTagLength: 16
          })
          decipher.setAAD(aad, { plaintextLength: ct.length })
          decipher.setAuthTag(tag)
          const inner = Buffer.concat([decipher.update(ct), decipher.final()])
          initialRxSeq = seq
          const ft = inner[4]
          const plen = inner.readUInt32BE(6)
          if (ft === HTUN_FT_HOST_TELEMETRY && plen === inner.length - 10) {
            const parsed = JSON.parse(inner.subarray(10).toString("utf8")) as Record<string, unknown>
            initialTelemetry = parseHostTelemetry(parsed, invite)
          }
        }
      } catch {
        // Initial telemetry is best-effort if host only responds to /v1/infer/info
      }

      ws.removeEventListener("message", onHandshakeMessage)
      ws.removeEventListener("close", onHandshakeClose)

      const transport = new RemoteTunnelTransport({
        invite,
        devicePubkeyHex,
        ws,
        c2hKey,
        h2cKey,
        telemetry: initialTelemetry,
        keepaliveMs: opts.keepaliveMs ?? HTUN_KEEPALIVE_MS,
        onTelemetry: opts.onTelemetry,
        onClose: opts.onClose
      })
      transport.lastRxSeq = initialRxSeq
      // Replay any extra buffered frames arrived during handshake
      while (pendingMessages.length > 0) {
        transport.handleEncryptedWireFrame(pendingMessages.shift()!, invite)
      }
      return transport
    } catch (err) {
      claimSecret.fill(0)
      try {
        ws.close()
      } catch {
        // ignore
      }
      throw err
    }
  }

  getTelemetry(): RemoteTunnelHostTelemetry {
    return this.telemetry
  }

  isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN
  }

  getLastPongAtMs(): number {
    return this.lastPongAtMs
  }

  private sendEncryptedFrame(
    streamId: number,
    frameType: number,
    flags: number,
    payload: Uint8Array
  ): void {
    if (this.closed) {
      throw new Error("Cloud GPU E2EE tunnel is closed.")
    }
    this.txSeq += 1n
    const seq = this.txSeq
    const inner = Buffer.allocUnsafe(10 + payload.byteLength)
    inner.writeUInt32BE(streamId >>> 0, 0)
    inner[4] = frameType & 0xff
    inner[5] = flags & 0xff
    inner.writeUInt32BE(payload.byteLength >>> 0, 6)
    if (payload.byteLength > 0) {
      Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(inner, 10)
    }
    const aad = Buffer.allocUnsafe(9)
    aad[0] = HTUN_MSG_DATA
    aad.writeBigUInt64BE(seq, 1)
    const nonce = Buffer.alloc(12)
    nonce.writeBigUInt64BE(seq, 4)
    const cipher = crypto.createCipheriv("chacha20-poly1305", this.c2hKey, nonce, {
      authTagLength: 16
    })
    cipher.setAAD(aad, { plaintextLength: inner.length })
    const ct = cipher.update(inner)
    const fin = cipher.final()
    const tag = cipher.getAuthTag()
    this.ws.send(Buffer.concat([aad, ct, fin, tag]))
  }

  private handleEncryptedWireFrame(wire: Buffer, invite: QCloudTunnelInvite): void {
    if (this.closed) return
    if (wire.length < 35 || wire[0] !== HTUN_MSG_DATA) {
      this.handleTransportClosed("protocol_error")
      return
    }
    const seq = wire.readBigUInt64BE(1)
    if (seq <= this.lastRxSeq) {
      this.handleTransportClosed("replay_seq_error")
      return
    }
    this.lastRxSeq = seq
    let inner: Buffer
    try {
      const aad = wire.subarray(0, 9)
      const nonce = Buffer.alloc(12)
      nonce.writeBigUInt64BE(seq, 4)
      const ct = wire.subarray(9, wire.length - 16)
      const tag = wire.subarray(wire.length - 16)
      const decipher = crypto.createDecipheriv("chacha20-poly1305", this.h2cKey, nonce, {
        authTagLength: 16
      })
      decipher.setAAD(aad, { plaintextLength: ct.length })
      decipher.setAuthTag(tag)
      inner = Buffer.concat([decipher.update(ct), decipher.final()])
    } catch {
      this.handleTransportClosed("aead_auth_failed")
      return
    }
    if (inner.length < 10) {
      this.handleTransportClosed("truncated_frame")
      return
    }
    const streamId = inner.readUInt32BE(0)
    const frameType = inner[4]!
    const flags = inner[5]!
    const plen = inner.readUInt32BE(6)
    if (plen !== inner.length - 10) {
      this.handleTransportClosed("bad_frame_length")
      return
    }
    const payload = inner.subarray(10)

    if (frameType === HTUN_FT_PONG) {
      this.lastPongAtMs = Date.now()
      return
    }
    if (frameType === HTUN_FT_PING) {
      try {
        this.sendEncryptedFrame(0, HTUN_FT_PONG, 0, payload)
      } catch {
        // ignore
      }
      return
    }
    if (frameType === HTUN_FT_HOST_TELEMETRY) {
      try {
        const parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>
        this.telemetry = parseHostTelemetry(parsed, invite)
        this.onTelemetry?.(this.telemetry)
      } catch {
        // ignore malformed telemetry
      }
      return
    }

    const st = this.streams.get(streamId)
    if (!st) return

    if (frameType === HTUN_FT_RESP_HEAD && !st.headResolved) {
      let status = 200
      const headers = new Headers()
      try {
        const parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>
        if (typeof parsed["status"] === "number" && Number.isInteger(parsed["status"])) {
          status = parsed["status"]
        }
        if (typeof parsed["headers"] === "object" && parsed["headers"] !== null) {
          for (const [k, v] of Object.entries(parsed["headers"] as Record<string, unknown>)) {
            if (typeof v === "string") headers.set(k, v)
          }
        }
      } catch {
        // default 200
      }
      const endNow = (flags & HTUN_FLAG_END_STREAM) !== 0
      const bodyStream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          st.controller = controller
          for (const chunk of st.bufferedChunks) {
            controller.enqueue(chunk)
          }
          st.bufferedChunks = []
          if (st.errored) {
            controller.error(st.errored)
          } else if (st.ended || endNow) {
            controller.close()
          }
        },
        cancel: () => {
          this.cancelStream(streamId)
        }
      })
      st.headResolved = true
      if (endNow) {
        st.ended = true
        this.cleanupStreamMap(streamId, st)
      }
      st.resolveHead(new Response(bodyStream, { status, headers }))
      return
    }

    if (frameType === HTUN_FT_RESP_BODY) {
      const endNow = (flags & HTUN_FLAG_END_STREAM) !== 0
      if (payload.byteLength > 0) {
        const copy = new Uint8Array(payload.byteLength)
        copy.set(payload)
        if (st.controller) {
          try {
            st.controller.enqueue(copy)
          } catch {
            // stream closed
          }
        } else {
          st.bufferedChunks.push(copy)
        }
      }
      if (endNow) {
        st.ended = true
        if (st.controller) {
          try {
            st.controller.close()
          } catch {
            // already closed
          }
        }
        this.cleanupStreamMap(streamId, st)
      }
    }
  }

  private cleanupStreamMap(streamId: number, st: ActiveStreamState): void {
    this.streams.delete(streamId)
    if (st.requestId && this.streamIdByRequestId.get(st.requestId) === streamId) {
      this.streamIdByRequestId.delete(st.requestId)
    }
  }

  cancelStream(streamId: number): boolean {
    const st = this.streams.get(streamId)
    if (!st) return false
    this.cleanupStreamMap(streamId, st)
    if (!this.closed) {
      try {
        this.sendEncryptedFrame(streamId, HTUN_FT_CANCEL_STREAM, 0, Buffer.alloc(0))
      } catch {
        // ignore
      }
    }
    const abortErr = new Error("stream_cancelled")
    if (!st.headResolved) {
      st.headResolved = true
      st.rejectHead(abortErr)
    } else if (st.controller && !st.ended) {
      st.ended = true
      try {
        st.controller.error(abortErr)
      } catch {
        // ignore
      }
    }
    return true
  }

  cancelByRequestId(requestId: string): boolean {
    const sid = this.streamIdByRequestId.get(requestId)
    if (sid !== undefined) {
      return this.cancelStream(sid)
    }
    return false
  }

  /**
   * Multiplexed HTTP/SSE `fetch` implementation tunneling every request through ChaCha20-Poly1305.
   */
  readonly fetchImpl: typeof fetch = async (input, init) => {
    if (this.closed) {
      throw new Error("Cloud GPU E2EE tunnel is closed.")
    }
    const req = input instanceof Request ? input : new Request(input, init)
    const parsedUrl = new URL(req.url)
    const method = (init?.method ?? req.method ?? "GET").toUpperCase()
    const headersObj: Record<string, string> = {}
    const mergedHeaders = new Headers(req.headers)
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => mergedHeaders.set(k, v))
    }
    mergedHeaders.forEach((v, k) => {
      headersObj[k.toLowerCase()] = v
    })
    const requestId = headersObj["x-oa-request-id"]

    let bodyBytes: Uint8Array = new Uint8Array(0)
    if (method !== "GET" && method !== "HEAD") {
      if (init?.body !== undefined && init.body !== null) {
        if (typeof init.body === "string") {
          bodyBytes = Buffer.from(init.body, "utf8")
        } else if (init.body instanceof Uint8Array) {
          bodyBytes = init.body
        } else if (init.body instanceof ArrayBuffer) {
          bodyBytes = new Uint8Array(init.body)
        } else {
          bodyBytes = new Uint8Array(await new Response(init.body).arrayBuffer())
        }
      } else if (input instanceof Request) {
        bodyBytes = new Uint8Array(await input.clone().arrayBuffer())
      }
    }

    const streamId = this.nextStreamId
    this.nextStreamId = this.nextStreamId >= 0x7fff_ffff ? 1 : this.nextStreamId + 1

    const signal = init?.signal ?? req.signal
    if (signal?.aborted) {
      throw new Error("Request aborted before entering Cloud GPU E2EE tunnel.")
    }

    const headPayload = Buffer.from(
      JSON.stringify({
        method,
        path: parsedUrl.pathname,
        headers: headersObj
      }),
      "utf8"
    )

    return await new Promise<Response>((resolveHead, rejectHead) => {
      const state: ActiveStreamState = {
        streamId,
        requestId,
        resolveHead,
        rejectHead,
        headResolved: false,
        controller: null,
        bufferedChunks: [],
        ended: false,
        errored: null
      }
      this.streams.set(streamId, state)
      if (requestId) {
        this.streamIdByRequestId.set(requestId, streamId)
      }

      const onAbort = () => {
        this.cancelStream(streamId)
      }
      signal?.addEventListener("abort", onAbort, { once: true })

      try {
        const hasBody = bodyBytes.byteLength > 0
        this.sendEncryptedFrame(
          streamId,
          HTUN_FT_REQ_HEAD,
          hasBody ? 0 : HTUN_FLAG_END_STREAM,
          headPayload
        )
        if (hasBody) {
          let off = 0
          while (off < bodyBytes.byteLength) {
            const end = Math.min(bodyBytes.byteLength, off + HTUN_REQ_CHUNK_BYTES)
            const isLast = end >= bodyBytes.byteLength
            this.sendEncryptedFrame(
              streamId,
              HTUN_FT_REQ_BODY,
              isLast ? HTUN_FLAG_END_STREAM : 0,
              bodyBytes.subarray(off, end)
            )
            off = end
          }
        }
      } catch (err) {
        signal?.removeEventListener("abort", onAbort)
        this.cleanupStreamMap(streamId, state)
        rejectHead(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  /**
   * Starts a local loopback-only (`127.0.0.1:0`) authenticated HTTP/SSE bridge forwarding
   * directly into the E2EE ChaCha20-Poly1305 tunnel so `@opencode/sdk/effect` streams natively.
   */
  async ensureLoopbackBridge(): Promise<{
    readonly baseUrl: string
    readonly authHeaderName: "x-oa-bridge-token"
    readonly authToken: string
  }> {
    if (this.bridgeBaseUrl && this.bridgeToken) {
      return {
        baseUrl: this.bridgeBaseUrl,
        authHeaderName: "x-oa-bridge-token",
        authToken: this.bridgeToken
      }
    }
    const token = crypto.randomBytes(32).toString("hex")
    const server = http.createServer((req, res) => {
      const supplied = String(req.headers["x-oa-bridge-token"] ?? "")
      if (
        supplied.length !== token.length ||
        !crypto.timingSafeEqual(Buffer.from(supplied, "utf8"), Buffer.from(token, "utf8"))
      ) {
        res.writeHead(403, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, code: "bridge_auth_required" }))
        return
      }
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const ac = new AbortController()
        req.socket.on("close", () => {
          if (!res.writableEnded) ac.abort()
        })
        const fwdHeaders: Record<string, string> = {}
        for (const [k, v] of Object.entries(req.headers)) {
          const kl = k.toLowerCase()
          if (kl === "host" || kl === "connection" || kl === "content-length" || kl === "x-oa-bridge-token") {
            continue
          }
          if (typeof v === "string") fwdHeaders[kl] = v
        }
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
        const reqPath = req.url || "/"
        void this.fetchImpl(`${this.virtualOrigin}${reqPath}`, {
          method: req.method || "GET",
          headers: fwdHeaders,
          ...(body && req.method !== "GET" && req.method !== "HEAD" ? { body } : {}),
          signal: ac.signal
        })
          .then(async (resp) => {
            const outHeaders: Record<string, string> = {}
            resp.headers.forEach((v, k) => {
              if (k.toLowerCase() !== "transfer-encoding" && k.toLowerCase() !== "content-length") {
                outHeaders[k] = v
              }
            })
            res.writeHead(resp.status, outHeaders)
            if (!resp.body) {
              res.end()
              return
            }
            const reader = resp.body.getReader()
            try {
              while (true) {
                const { value, done } = await reader.read()
                if (done) break
                if (value && !res.destroyed) {
                  res.write(Buffer.from(value))
                }
              }
            } finally {
              try {
                await reader.cancel()
              } catch {
                // ignore
              }
              if (!res.writableEnded) res.end()
            }
          })
          .catch((err) => {
            if (!res.headersSent) {
              res.writeHead(502, { "content-type": "application/json" })
              res.end(
                JSON.stringify({
                  ok: false,
                  code: "tunnel_bridge_error",
                  error: err instanceof Error ? err.message : String(err)
                })
              )
            } else if (!res.writableEnded) {
              res.end()
            }
          })
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    server.unref()
    const addr = server.address() as AddressInfo
    this.bridgeServer = server
    this.bridgeBaseUrl = `http://127.0.0.1:${addr.port}`
    this.bridgeToken = token
    return {
      baseUrl: this.bridgeBaseUrl,
      authHeaderName: "x-oa-bridge-token",
      authToken: token
    }
  }

  private handleTransportClosed(reason: string): void {
    if (this.closed) return
    this.closed = true
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
      this.keepaliveTimer = null
    }
    this.c2hKey.fill(0)
    this.h2cKey.fill(0)
    const err = new Error(`Cloud GPU E2EE tunnel closed (${reason}).`)
    for (const [, st] of this.streams) {
      if (!st.headResolved) {
        st.headResolved = true
        st.rejectHead(err)
      } else if (st.controller && !st.ended) {
        st.ended = true
        try {
          st.controller.error(err)
        } catch {
          // ignore
        }
      }
    }
    this.streams.clear()
    this.streamIdByRequestId.clear()
    if (this.bridgeServer) {
      try {
        this.bridgeServer.close()
      } catch {
        // ignore
      }
      this.bridgeServer = null
      this.bridgeBaseUrl = null
      this.bridgeToken = null
    }
    this.onClose?.(reason)
  }

  close(): void {
    if (!this.closed) {
      try {
        this.ws.close(1000, "client_disconnect")
      } catch {
        // ignore
      }
      this.handleTransportClosed("client_disconnect")
    }
  }
}

export const connectRemoteTunnelInvite = (
  oat1Invite: string,
  opts?: ConnectRemoteTunnelOptions
): Promise<RemoteTunnelTransport> => RemoteTunnelTransport.connect(oat1Invite, opts)
