import {
  Clock,
  Data,
  Deferred,
  Duration,
  Effect as TunnelEffect,
  Exit,
  Fiber,
  Option,
  Schedule,
  Scope
} from "effect"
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
import dgram from "node:dgram"
import type http from "node:http"
import {
  decodeCloudTunnelInvite,
  makeE2eeTunnelVirtualOrigin,
  type QCloudTunnelInvite
} from "@openagentsinc/shared/agent-q-routing.ts"
import {
  parseHostTelemetry,
  type RemoteTunnelAttestationQuoteVerifier,
  type RemoteTunnelHostTelemetry
} from "./remoteTunnelAttestation.ts"
import {
  buildPhase1ClaimRequest,
  DEFAULT_TUNNEL_REKEY_MAX_BYTES,
  DEFAULT_TUNNEL_REKEY_MAX_MS,
  derivePhase1TunnelKeysAndVerifyConfirm,
  deriveTunnelRekeyKeys,
  HTUN_MSG_CLAIM_ERR,
  HTUN_MSG_CLAIM_OK,
  HTUN_MSG_DATA,
  HTUN_MSG_DATA_UDP,
  MLKEM768_EK_BYTES,
  openTunnelWireFrame,
  sealTunnelWireFrame,
  startRemoteTunnelLoopbackBridge,
  toRelayWsUrl
} from "./remoteTunnelHelpers.ts"
import type { VerifyHardwareTeeQuoteOptions } from "./teeQuoteVerifier.ts"
import { probeReflexiveUdpAddress, UtpFramedPeer } from "./utpPeer.ts"

export {
  DEFAULT_TUNNEL_REKEY_MAX_BYTES,
  DEFAULT_TUNNEL_REKEY_MAX_MS,
  deriveTunnelRekeyKeys
}

const HTUN_FT_REQ_HEAD = 0x01
const HTUN_FT_REQ_BODY = 0x02
const HTUN_FT_RESP_HEAD = 0x03
const HTUN_FT_RESP_BODY = 0x04
const HTUN_FT_CANCEL_STREAM = 0x05
const HTUN_FT_PING = 0x06
const HTUN_FT_PONG = 0x07
const HTUN_FT_HOST_TELEMETRY = 0x08
const HTUN_FT_P2P_OFFER = 0x09
const HTUN_FT_P2P_ANSWER = 0x0a
const HTUN_FT_P2P_FALLBACK = 0x0b
const HTUN_FT_REKEY = 0x0c
const HTUN_FT_REKEY_ACK = 0x0d

const HTUN_FLAG_END_STREAM = 0x01
const HTUN_REQ_CHUNK_BYTES = 16_384
const HTUN_KEEPALIVE_MS = 15_000

export type RemoteTunnelKexMode = "x25519_v1" | "hybrid_x25519_mlkem768_v2"

export interface RemoteTunnelTransportStats {
  readonly kexMode: RemoteTunnelKexMode
  readonly rekeyEpoch: number
  readonly rekeyCount: number
  readonly p2pStatus: "relay" | "direct_udp"
  readonly p2pRttMs?: number | undefined
  readonly relayTxFrames: number
  readonly relayRxFrames: number
  readonly directUdpTxFrames: number
  readonly directUdpRxFrames: number
  readonly relayDataFramesAfterUpgrade: number
}

export interface RemoteTunnelP2pResult {
  readonly upgraded: boolean
  readonly status: "direct_udp" | "relay"
  readonly rttMs?: number | undefined
  readonly peer?: { readonly ip: string; readonly port: number } | undefined
  readonly reason?: string | undefined
}

export interface ConnectRemoteTunnelOptions {
  readonly devicePubkeyHex?: string | undefined
  readonly allowLoopbackRelay?: boolean | undefined
  /** Require hybrid X25519 + ML-KEM-768 PQC handshake (default: true). Never silently downgrade to classical v1. */
  readonly requirePqc?: boolean | undefined
  readonly handshakeTimeoutMs?: number | undefined
  readonly keepaliveMs?: number | undefined
  /** Periodic directional AEAD rekey byte threshold (default: 1 GiB). */
  readonly rekeyMaxBytes?: number | undefined
  /** Periodic directional AEAD rekey interval in ms (default: 15 minutes / 900_000 ms). */
  readonly rekeyMaxMs?: number | undefined
  /** Optional hardware root-CA quote verifier override (defaults to `verifyHardwareTeeQuote`). */
  readonly verifyAttestationQuote?: RemoteTunnelAttestationQuoteVerifier | undefined
  /** Trusted CA roots & measurement allowlists passed to the default `verifyHardwareTeeQuote` verifier. */
  readonly teeVerificationOptions?: VerifyHardwareTeeQuoteOptions | undefined
  /** If true, refuse connections unless hardware TEE attestation passes verification. */
  readonly requireHardwareAttestation?: boolean | undefined
  readonly onTelemetry?: ((telemetry: RemoteTunnelHostTelemetry) => void) | undefined
  readonly onClose?: ((reason: string) => void) | undefined
  /** Optional WebSocket factory for deterministic in-memory testing. */
  readonly webSocketFactory?: ((url: string) => WebSocket) | undefined
}

export class RemoteTunnelTransportError extends Data.TaggedError("RemoteTunnelTransportError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toTunnelError = (err: unknown): RemoteTunnelTransportError =>
  err instanceof RemoteTunnelTransportError
    ? err
    : new RemoteTunnelTransportError({
        message: err instanceof Error ? err.message : String(err),
        cause: err
      })

interface ActiveStreamState {
  readonly streamId: number
  readonly requestId?: string | undefined
  readonly headDeferred: Deferred.Deferred<Response, RemoteTunnelTransportError>
  headResolved: boolean
  controller: ReadableStreamDefaultController<Uint8Array> | null
  bufferedChunks: Array<Uint8Array>
  ended: boolean
  errored: Error | null
  cleanupAbort?: (() => void) | undefined
}

const bindUdpSocketEffect = (
  sock: dgram.Socket
): TunnelEffect.Effect<void, RemoteTunnelTransportError> =>
  TunnelEffect.callback<void, RemoteTunnelTransportError>((resume) => {
    let settled = false
    const cleanup = (): void => {
      sock.off("error", onError)
      sock.off("listening", onListening)
    }
    const onError = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(TunnelEffect.fail(toTunnelError(err)))
    }
    const onListening = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(TunnelEffect.void)
    }
    sock.once("error", onError)
    sock.once("listening", onListening)
    sock.bind(0, "0.0.0.0")
    return TunnelEffect.sync(() => {
      settled = true
      cleanup()
    })
  })

const logTunnelIgnored = (context: string, err: unknown): void => {
  TunnelEffect.runFork(
    TunnelEffect.logDebug(`RemoteTunnelTransport.${context}`, {
      reason: err instanceof Error ? err.message : String(err)
    })
  )
}

export class RemoteTunnelTransport {
  readonly sessionId: string
  readonly relayOrigin: string
  readonly virtualOrigin: string
  readonly hostPubkeyHex: string
  readonly devicePubkeyHex: string
  private readonly invite: QCloudTunnelInvite
  private readonly kexMode: RemoteTunnelKexMode
  private readonly ws: WebSocket
  private readonly clock: Clock.Clock
  private readonly transportScope: Scope.Closeable
  private c2hKey: Buffer
  private h2cKey: Buffer
  private rekeyEpoch = 0
  private rekeyCount = 0
  private rekeyInFlight = false
  private pendingRekeyEpoch = 0
  private pendingNextH2cKey: Buffer | null = null
  private rekeyBytes = 0
  private rekeyStartedAtMs: number
  private readonly rekeyMaxBytes: number
  private readonly rekeyMaxMs: number
  private readonly onTelemetry?: ((telemetry: RemoteTunnelHostTelemetry) => void) | undefined
  private readonly onClose?: ((reason: string) => void) | undefined
  private readonly verifyAttestationQuote?: ConnectRemoteTunnelOptions["verifyAttestationQuote"]
  private readonly teeVerificationOptions?: VerifyHardwareTeeQuoteOptions | undefined
  private readonly requireHardwareAttestation?: boolean | undefined
  private txSeq = 0n
  private lastRxSeq = 0n
  private udpTxSeq = 0n
  private udpLastRxSeq = 0n
  private nextStreamId = 1
  private closed = false
  private telemetry: RemoteTunnelHostTelemetry
  private p2pStatus: "relay" | "direct_udp" = "relay"
  private p2pPeer: { readonly ip: string; readonly port: number } | null = null
  private p2pRttMs: number | undefined = undefined
  private p2pSock: dgram.Socket | null = null
  private p2pUtp: UtpFramedPeer | null = null
  private p2pTickFiber: Fiber.Fiber<unknown, never> | null = null
  private p2pUpgradedAtMs: number | null = null
  private relayTxFrames = 0
  private relayRxFrames = 0
  private directUdpTxFrames = 0
  private directUdpRxFrames = 0
  private relayDataFramesAfterUpgrade = 0
  private p2pAnswerDeferred: Deferred.Deferred<Record<string, unknown>> | null = null
  private readonly streams = new Map<number, ActiveStreamState>()
  private readonly streamIdByRequestId = new Map<string, number>()
  private lastPongAtMs: number
  private bridgeServer: http.Server | null = null
  private bridgeBaseUrl: string | null = null
  private bridgeToken: string | null = null

  private constructor(init: {
    readonly invite: QCloudTunnelInvite
    readonly kexMode: RemoteTunnelKexMode
    readonly devicePubkeyHex: string
    readonly ws: WebSocket
    readonly clock: Clock.Clock
    readonly transportScope: Scope.Closeable
    readonly c2hKey: Buffer
    readonly h2cKey: Buffer
    readonly telemetry: RemoteTunnelHostTelemetry
    readonly rekeyMaxBytes: number
    readonly rekeyMaxMs: number
    readonly verifyAttestationQuote?: ConnectRemoteTunnelOptions["verifyAttestationQuote"]
    readonly teeVerificationOptions?: VerifyHardwareTeeQuoteOptions | undefined
    readonly requireHardwareAttestation?: boolean | undefined
    readonly onTelemetry?: ((telemetry: RemoteTunnelHostTelemetry) => void) | undefined
    readonly onClose?: ((reason: string) => void) | undefined
  }) {
    this.invite = init.invite
    this.kexMode = init.kexMode
    this.sessionId = init.invite.s
    this.relayOrigin = init.invite.r
    this.virtualOrigin = makeE2eeTunnelVirtualOrigin(init.invite.s)
    this.hostPubkeyHex = init.invite.h
    this.devicePubkeyHex = init.devicePubkeyHex
    this.ws = init.ws
    this.clock = init.clock
    this.transportScope = init.transportScope
    this.c2hKey = init.c2hKey
    this.h2cKey = init.h2cKey
    this.rekeyMaxBytes = init.rekeyMaxBytes
    this.rekeyMaxMs = init.rekeyMaxMs
    const nowMs = init.clock.currentTimeMillisUnsafe()
    this.rekeyStartedAtMs = nowMs
    this.lastPongAtMs = nowMs
    this.telemetry = init.telemetry
    this.verifyAttestationQuote = init.verifyAttestationQuote
    this.teeVerificationOptions = init.teeVerificationOptions
    this.requireHardwareAttestation = init.requireHardwareAttestation
    this.onTelemetry = init.onTelemetry
    this.onClose = init.onClose

    this.ws.addEventListener("message", (ev) => {
      const buf = Buffer.from(ev.data as ArrayBuffer)
      this.handleEncryptedWireFrame(buf, init.invite, 0)
    })
    this.ws.addEventListener("close", () => {
      this.handleTransportClosed("tunnel_closed")
    })
    this.ws.addEventListener("error", () => {
      this.handleTransportClosed("tunnel_error")
    })
  }

  private startBackgroundFibersEffect(keepaliveMs: number): TunnelEffect.Effect<void> {
    const self = this
    return TunnelEffect.gen(function* () {
      if (keepaliveMs > 0) {
        const pingOnce = TunnelEffect.sync(() => {
          if (self.closed) return
          try {
            const ts = Buffer.alloc(8)
            ts.writeBigUInt64BE(BigInt(self.clock.currentTimeMillisUnsafe()), 0)
            self.sendEncryptedFrame(0, HTUN_FT_PING, 0, ts)
          } catch (err) {
            logTunnelIgnored("keepaliveSend", err)
            self.handleTransportClosed("keepalive_send_failed")
          }
        })
        yield* TunnelEffect.sleep(Duration.millis(keepaliveMs)).pipe(
          TunnelEffect.andThen(
            pingOnce.pipe(TunnelEffect.repeat(Schedule.spaced(Duration.millis(keepaliveMs))))
          ),
          TunnelEffect.ignore,
          TunnelEffect.forkIn(self.transportScope)
        )
      }

      const rekeyPollMs = Math.max(25, Math.min(30_000, Math.floor(self.rekeyMaxMs / 2)))
      const rekeyOnce = TunnelEffect.sync(() => {
        if (self.closed) return
        if (self.shouldInitiateRekey()) {
          try {
            self.initiateRekey()
          } catch (err) {
            logTunnelIgnored("rekeyTimer", err)
            self.handleTransportClosed("rekey_timer_failed")
          }
        }
      })
      yield* TunnelEffect.sleep(Duration.millis(rekeyPollMs)).pipe(
        TunnelEffect.andThen(
          rekeyOnce.pipe(TunnelEffect.repeat(Schedule.spaced(Duration.millis(rekeyPollMs))))
        ),
        TunnelEffect.ignore,
        TunnelEffect.forkIn(self.transportScope)
      )
    })
  }

  static connectEffect(
    oat1Invite: string,
    opts: ConnectRemoteTunnelOptions = {}
  ): TunnelEffect.Effect<RemoteTunnelTransport, RemoteTunnelTransportError> {
    return TunnelEffect.gen(function* () {
      const clock = yield* Clock.clockWith((c) => TunnelEffect.succeed(c))
      const invite = yield* TunnelEffect.try({
        try: () =>
          decodeCloudTunnelInvite(oat1Invite, {
            allowLoopbackRelay: opts.allowLoopbackRelay
          }),
        catch: (err) => toTunnelError(err)
      })
      if (invite.exp <= clock.currentTimeMillisUnsafe()) {
        return yield* TunnelEffect.fail(
          new RemoteTunnelTransportError({ message: "Cloud GPU tunnel invite has expired." })
        )
      }
      const requirePqc = opts.requirePqc !== false || invite.pqRequired === true
      const hasPqInviteKey = typeof invite.pq === "string" && invite.pq.trim().length > 0
      if (requirePqc && !hasPqInviteKey) {
        return yield* TunnelEffect.fail(
          new RemoteTunnelTransportError({
            message:
              "PQC_REQUIRED_DOWNGRADE_REFUSED: Cloud GPU tunnel invite is missing required ML-KEM-768 encapsulation key (pq)."
          })
        )
      }
      let decodedPqEk: Buffer | null = null
      if (hasPqInviteKey) {
        const ekRaw = Buffer.from(invite.pq!.trim(), "base64url")
        if (ekRaw.length !== MLKEM768_EK_BYTES) {
          const prefix = requirePqc ? "PQC_REQUIRED_DOWNGRADE_REFUSED: " : ""
          return yield* TunnelEffect.fail(
            new RemoteTunnelTransportError({
              message: `${prefix}Invalid ML-KEM-768 encapsulation key length in invite (${ekRaw.length}).`
            })
          )
        }
        decodedPqEk = ekRaw
      }
      const devicePubkeyHex =
        opts.devicePubkeyHex && /^[0-9a-f]{64}$/i.test(opts.devicePubkeyHex)
          ? opts.devicePubkeyHex.toLowerCase()
          : crypto.randomBytes(32).toString("hex")

      const wsUrl = toRelayWsUrl(invite.r, invite.s)
      const timeoutMs = Math.max(1_000, opts.handshakeTimeoutMs ?? 10_000)

      const ws = opts.webSocketFactory ? opts.webSocketFactory(wsUrl) : new WebSocket(wsUrl)
      ws.binaryType = "arraybuffer"

      const pendingMessages: Array<Buffer> = []
      let nextWaiter: Deferred.Deferred<Buffer, RemoteTunnelTransportError> | null = null

      const onHandshakeMessage = (ev: MessageEvent) => {
        const buf = Buffer.from(ev.data as ArrayBuffer)
        if (nextWaiter) {
          const w = nextWaiter
          nextWaiter = null
          Deferred.doneUnsafe(w, Exit.succeed(buf))
        } else {
          pendingMessages.push(buf)
        }
      }
      const onHandshakeClose = () => {
        if (nextWaiter) {
          const w = nextWaiter
          nextWaiter = null
          Deferred.doneUnsafe(
            w,
            Exit.fail(
              new RemoteTunnelTransportError({
                message:
                  "Cloud GPU tunnel closed during Phase-1 Claim-and-Pin handshake (invite may already be claimed)."
              })
            )
          )
        }
      }
      ws.addEventListener("message", onHandshakeMessage)
      ws.addEventListener("close", onHandshakeClose)

      const waitNextMessageEffect = (
        ms: number
      ): TunnelEffect.Effect<Buffer, RemoteTunnelTransportError> =>
        TunnelEffect.gen(function* () {
          if (pendingMessages.length > 0) {
            return pendingMessages.shift()!
          }
          const deferred = yield* Deferred.make<Buffer, RemoteTunnelTransportError>()
          nextWaiter = deferred
          const timed = yield* Deferred.await(deferred).pipe(
            TunnelEffect.timeoutOption(Duration.millis(ms)),
            TunnelEffect.ensuring(
              TunnelEffect.sync(() => {
                if (nextWaiter === deferred) {
                  nextWaiter = null
                }
              })
            )
          )
          if (Option.isNone(timed)) {
            return yield* TunnelEffect.fail(
              new RemoteTunnelTransportError({
                message: "Timed out waiting for Cloud GPU tunnel handshake reply."
              })
            )
          }
          return timed.value
        })

      const claimSecret = Buffer.from(invite.k, "hex")
      let handshakeSucceeded = false

      return yield* TunnelEffect.gen(function* () {
        const openOpt = yield* TunnelEffect.callback<void, RemoteTunnelTransportError>((resume) => {
          let settled = false
          const cleanup = (): void => {
            ws.removeEventListener("open", onOpen)
            ws.removeEventListener("error", onError)
          }
          const onOpen = (): void => {
            if (settled) return
            settled = true
            cleanup()
            resume(TunnelEffect.void)
          }
          const onError = (): void => {
            if (settled) return
            settled = true
            cleanup()
            resume(
              TunnelEffect.fail(
                new RemoteTunnelTransportError({
                  message: `Failed to connect to tunnel relay ${invite.r} (already claimed or unreachable).`
                })
              )
            )
          }
          ws.addEventListener("open", onOpen, { once: true })
          ws.addEventListener("error", onError, { once: true })
          if (ws.readyState === WebSocket.OPEN) {
            onOpen()
          }
          return TunnelEffect.sync(() => {
            settled = true
            cleanup()
          })
        }).pipe(TunnelEffect.timeoutOption(Duration.millis(timeoutMs)))

        if (Option.isNone(openOpt)) {
          return yield* TunnelEffect.fail(
            new RemoteTunnelTransportError({
              message: `Timed out connecting to tunnel relay ${invite.r}.`
            })
          )
        }

        const sidBytes = Buffer.from(invite.s, "ascii")
        const hostPk = Buffer.from(invite.h, "hex")
        const clientDevicePk = Buffer.from(devicePubkeyHex, "hex")
        const ephPair = crypto.generateKeyPairSync("x25519")
        const clientEphPk = ephPair.publicKey.export({ format: "der", type: "spki" }).subarray(12)

        const { kexMode, mlkemShared, wireFrame } = yield* TunnelEffect.try({
          try: () =>
            buildPhase1ClaimRequest({
              claimSecret,
              sidBytes,
              hostPk,
              clientDevicePk,
              clientEphPk,
              decodedPqEk
            }),
          catch: (err) => toTunnelError(err)
        })
        ws.send(wireFrame)

        const claimReply = yield* waitNextMessageEffect(timeoutMs).pipe(
          TunnelEffect.tapError(() =>
            TunnelEffect.sync(() => {
              mlkemShared?.fill(0)
            })
          )
        )
        if (claimReply.length >= 1 && claimReply[0] === HTUN_MSG_CLAIM_ERR) {
          mlkemShared?.fill(0)
          return yield* TunnelEffect.fail(
            new RemoteTunnelTransportError({
              message:
                "Cloud GPU host rejected Phase-1 claim (invalid, downgraded, or expired invite)."
            })
          )
        }
        if (claimReply.length !== 33 || claimReply[0] !== HTUN_MSG_CLAIM_OK) {
          mlkemShared?.fill(0)
          return yield* TunnelEffect.fail(
            new RemoteTunnelTransportError({
              message: `Malformed Phase-1 CLAIM_OK frame (${claimReply.length} bytes).`
            })
          )
        }

        const { c2hKey, h2cKey } = yield* TunnelEffect.try({
          try: () =>
            derivePhase1TunnelKeysAndVerifyConfirm({
              kexMode,
              claimSecret,
              sidBytes,
              hostPk,
              clientDevicePk,
              clientEphPk,
              ephPrivateKey: ephPair.privateKey,
              mlkemShared,
              claimReply
            }),
          catch: (err) => toTunnelError(err)
        })

        // Immediately zeroize one-time claim secret from memory!
        claimSecret.fill(0)

        // Wait briefly for initial encrypted HOST_TELEMETRY (0x08) frame
        let initialTelemetry: RemoteTunnelHostTelemetry | null = null
        let initialRxSeq = 0n
        let attestationError: RemoteTunnelTransportError | null = null
        const firstDataRes = yield* TunnelEffect.result(
          waitNextMessageEffect(Math.min(3_000, timeoutMs))
        )
        if (firstDataRes._tag === "Success") {
          try {
            const firstData = firstDataRes.success
            if (firstData.length >= 35 && firstData[0] === HTUN_MSG_DATA) {
              const seq = firstData.readBigUInt64BE(1)
              const inner = openTunnelWireFrame(h2cKey, 0, seq, firstData)
              initialRxSeq = seq
              const ft = inner[4]
              const plen = inner.readUInt32BE(6)
              if (ft === HTUN_FT_HOST_TELEMETRY && plen === inner.length - 10) {
                const parsed = JSON.parse(
                  inner.subarray(10).toString("utf8")
                ) as Record<string, unknown>
                try {
                  initialTelemetry = parseHostTelemetry(
                    parsed,
                    invite,
                    opts.verifyAttestationQuote,
                    opts.requireHardwareAttestation,
                    opts.teeVerificationOptions
                  )
                } catch (attErr) {
                  attestationError = toTunnelError(attErr)
                }
              }
            }
          } catch (err) {
            logTunnelIgnored("nonFatal", err)
          }
        } else {
          logTunnelIgnored("initialTelemetryTimeout", firstDataRes.failure)
        }
        if (attestationError) {
          return yield* TunnelEffect.fail(attestationError)
        }
        if (initialTelemetry === null) {
          initialTelemetry = yield* TunnelEffect.try({
            try: () =>
              parseHostTelemetry(
                {},
                invite,
                opts.verifyAttestationQuote,
                opts.requireHardwareAttestation,
                opts.teeVerificationOptions
              ),
            catch: (err) => toTunnelError(err)
          })
        }

        ws.removeEventListener("message", onHandshakeMessage)
        ws.removeEventListener("close", onHandshakeClose)

        const transportScope = yield* Scope.make()
        const transport = new RemoteTunnelTransport({
          invite,
          kexMode,
          devicePubkeyHex,
          ws,
          clock,
          transportScope,
          c2hKey,
          h2cKey,
          telemetry: initialTelemetry,
          rekeyMaxBytes:
            typeof opts.rekeyMaxBytes === "number" &&
            Number.isFinite(opts.rekeyMaxBytes) &&
            opts.rekeyMaxBytes >= 256
              ? Math.floor(opts.rekeyMaxBytes)
              : DEFAULT_TUNNEL_REKEY_MAX_BYTES,
          rekeyMaxMs:
            typeof opts.rekeyMaxMs === "number" &&
            Number.isFinite(opts.rekeyMaxMs) &&
            opts.rekeyMaxMs >= 50
              ? Math.floor(opts.rekeyMaxMs)
              : DEFAULT_TUNNEL_REKEY_MAX_MS,
          verifyAttestationQuote: opts.verifyAttestationQuote,
          teeVerificationOptions: opts.teeVerificationOptions,
          requireHardwareAttestation: opts.requireHardwareAttestation,
          onTelemetry: opts.onTelemetry,
          onClose: opts.onClose
        })
        transport.lastRxSeq = initialRxSeq
        yield* transport.startBackgroundFibersEffect(opts.keepaliveMs ?? HTUN_KEEPALIVE_MS)
        // Replay any extra buffered frames arrived during handshake
        while (pendingMessages.length > 0) {
          transport.handleEncryptedWireFrame(pendingMessages.shift()!, invite, 0)
        }
        handshakeSucceeded = true
        return transport
      }).pipe(
        TunnelEffect.ensuring(
          TunnelEffect.sync(() => {
            if (!handshakeSucceeded) {
              claimSecret.fill(0)
              ws.removeEventListener("message", onHandshakeMessage)
              ws.removeEventListener("close", onHandshakeClose)
              try {
                ws.close()
              } catch (err) {
                logTunnelIgnored("nonFatal", err)
              }
            }
          })
        )
      )
    })
  }

  static async connect(
    oat1Invite: string,
    opts: ConnectRemoteTunnelOptions = {}
  ): Promise<RemoteTunnelTransport> {
    return TunnelEffect.runPromise(RemoteTunnelTransport.connectEffect(oat1Invite, opts))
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

  getKexMode(): RemoteTunnelKexMode {
    return this.kexMode
  }

  getRekeyEpoch(): number {
    return this.rekeyEpoch
  }

  getP2pStatus(): "relay" | "direct_udp" {
    return this.p2pStatus
  }

  getP2pPeer(): { readonly ip: string; readonly port: number } | null {
    return this.p2pPeer
  }

  getP2pRttMs(): number | undefined {
    return this.p2pRttMs
  }

  getTransportStats(): RemoteTunnelTransportStats {
    return {
      kexMode: this.kexMode,
      rekeyEpoch: this.rekeyEpoch,
      rekeyCount: this.rekeyCount,
      p2pStatus: this.p2pStatus,
      ...(this.p2pRttMs !== undefined ? { p2pRttMs: this.p2pRttMs } : {}),
      relayTxFrames: this.relayTxFrames,
      relayRxFrames: this.relayRxFrames,
      directUdpTxFrames: this.directUdpTxFrames,
      directUdpRxFrames: this.directUdpRxFrames,
      relayDataFramesAfterUpgrade: this.relayDataFramesAfterUpgrade
    }
  }

  private shouldInitiateRekey(nowMs = this.clock.currentTimeMillisUnsafe()): boolean {
    if (this.closed || this.rekeyInFlight || this.rekeyEpoch >= 0xffff_ffff) return false
    return (
      this.rekeyBytes >= this.rekeyMaxBytes ||
      nowMs - this.rekeyStartedAtMs >= this.rekeyMaxMs
    )
  }

  private initiateRekey(): boolean {
    if (this.closed || this.rekeyInFlight || this.rekeyEpoch >= 0xffff_ffff) return false
    const nextEpoch = this.rekeyEpoch + 1
    const next = deriveTunnelRekeyKeys(this.c2hKey, this.h2cKey, this.sessionId, nextEpoch)
    const payload = Buffer.allocUnsafe(4)
    payload.writeUInt32BE(nextEpoch >>> 0, 0)
    // Encrypt REKEY(nextEpoch) under the CURRENT c2hKey before switching TX key.
    this.sendEncryptedFrame(0, HTUN_FT_REKEY, 0, payload)
    this.c2hKey.fill(0)
    this.c2hKey = next.c2hKey
    this.pendingNextH2cKey?.fill(0)
    this.pendingNextH2cKey = next.h2cKey
    this.rekeyInFlight = true
    this.pendingRekeyEpoch = nextEpoch
    this.rekeyBytes = 0
    this.rekeyStartedAtMs = this.clock.currentTimeMillisUnsafe()
    return true
  }

  /**
   * Fiber-native Accountless P2P Direct-UDP upgrade & real BEP 29 uTP data migration (#14442 Wave P2).
   */
  attemptP2pDirectUdpUpgradeEffect(opts?: {
    readonly advertiseIp?: string | undefined
    readonly udpProbeAddr?: { readonly ip: string; readonly port: number } | undefined
    readonly timeoutMs?: number | undefined
    readonly probeTargetPortOverride?: number | undefined
  }): TunnelEffect.Effect<RemoteTunnelP2pResult> {
    const self = this
    return TunnelEffect.gen(function* () {
      if (self.closed) {
        return { upgraded: false, status: "relay" as const, reason: "tunnel_closed" }
      }
      self.teardownDirectUdp()
      const timeoutMs = Math.max(150, Math.min(5_000, opts?.timeoutMs ?? 1_500))
      const clientNonceHex = crypto.randomBytes(16).toString("hex")
      const sock = dgram.createSocket("udp4")
      let keepSocketOpen = false

      return yield* TunnelEffect.gen(function* () {
        yield* bindUdpSocketEffect(sock)
        const localAddr = sock.address()
        let advIp = opts?.advertiseIp?.trim() || "127.0.0.1"
        let advPort = localAddr.port
        if (opts?.udpProbeAddr) {
          const probeAddr = opts.udpProbeAddr
          const reflexive = yield* TunnelEffect.tryPromise({
            try: () =>
              probeReflexiveUdpAddress(sock, probeAddr.ip, probeAddr.port, Math.min(600, timeoutMs)),
            catch: (err) => toTunnelError(err)
          })
          if (reflexive) {
            advIp = reflexive.ip
            advPort = reflexive.port
          }
        }
        const offerPayload = Buffer.from(
          JSON.stringify({
            ip: advIp,
            port: advPort,
            nonceHex: clientNonceHex
          }),
          "utf8"
        )

        const answerDeferred = yield* Deferred.make<Record<string, unknown>>()
        self.p2pAnswerDeferred = answerDeferred
        self.sendEncryptedFrameOnPath(0, HTUN_FT_P2P_OFFER, 0, offerPayload, 0)
        const answerOpt = yield* Deferred.await(answerDeferred).pipe(
          TunnelEffect.timeoutOption(Duration.millis(timeoutMs)),
          TunnelEffect.ensuring(
            TunnelEffect.sync(() => {
              if (self.p2pAnswerDeferred === answerDeferred) {
                self.p2pAnswerDeferred = null
              }
            })
          )
        )
        if (Option.isNone(answerOpt)) {
          return yield* TunnelEffect.fail(
            new RemoteTunnelTransportError({ message: "p2p_answer_timeout" })
          )
        }
        const answer = answerOpt.value
        if (
          answer["ok"] !== true ||
          typeof answer["ip"] !== "string" ||
          typeof answer["port"] !== "number" ||
          typeof answer["nonceHex"] !== "string" ||
          !/^[0-9a-f]{32}$/i.test(answer["nonceHex"])
        ) {
          self.p2pStatus = "relay"
          return { upgraded: false, status: "relay" as const, reason: "host_declined_p2p" }
        }

        const hostIp = answer["ip"]
        const hostPort = opts?.probeTargetPortOverride ?? Math.floor(answer["port"])
        const hostNonceHex = answer["nonceHex"].toLowerCase()
        const probeMsg = Buffer.concat([
          Buffer.from("oa-infer-p2p-probe:", "ascii"),
          Buffer.from(self.sessionId, "ascii"),
          Buffer.from(clientNonceHex, "ascii"),
          Buffer.from(hostNonceHex, "ascii")
        ])
        const clientMac = crypto.createHmac("sha256", self.c2hKey).update(probeMsg).digest()
        const expectedHostMac = crypto.createHmac("sha256", self.h2cKey).update(probeMsg).digest()
        const probePkt = Buffer.concat([Buffer.from("P2P1", "ascii"), clientMac])

        const t0 = self.clock.currentTimeMillisUnsafe()
        const verified = yield* TunnelEffect.gen(function* () {
          const matched = yield* Deferred.make<void>()
          const onProbeMsg = (msg: Buffer): void => {
            if (
              msg.length === 36 &&
              msg[0] === 0x50 &&
              msg[1] === 0x32 &&
              msg[2] === 0x50 &&
              msg[3] === 0x31 &&
              crypto.timingSafeEqual(msg.subarray(4, 36), expectedHostMac)
            ) {
              Deferred.doneUnsafe(matched, Exit.void)
            }
          }
          sock.on("message", onProbeMsg)
          const sendProbe = TunnelEffect.sync(() => {
            try {
              sock.send(probePkt, hostPort, hostIp)
            } catch (err) {
              logTunnelIgnored("nonFatal", err)
            }
          })
          const retryFiber = yield* TunnelEffect.forkChild(
            sendProbe.pipe(TunnelEffect.repeat(Schedule.spaced(Duration.millis(80))))
          )
          return yield* Deferred.await(matched).pipe(
            TunnelEffect.timeoutOption(Duration.millis(timeoutMs)),
            TunnelEffect.map((opt) => ({
              ok: Option.isSome(opt),
              rttMs: Math.max(0, self.clock.currentTimeMillisUnsafe() - t0)
            })),
            TunnelEffect.ensuring(
              Fiber.interrupt(retryFiber).pipe(
                TunnelEffect.andThen(
                  TunnelEffect.sync(() => {
                    sock.off("message", onProbeMsg)
                  })
                )
              )
            )
          )
        })

        if (!verified.ok) {
          self.p2pStatus = "relay"
          self.p2pPeer = null
          return {
            upgraded: false,
            status: "relay" as const,
            reason: "udp_unreachable_fallback_relay"
          }
        }

        // Establish live BEP 29 uTP stream over the verified direct UDP socket!
        const utpReadyDeferred = yield* Deferred.make<boolean>()
        const utpPeer = new UtpFramedPeer({
          sendPacket: (pkt) => {
            if (self.closed || self.p2pSock !== sock) return
            try {
              sock.send(pkt, hostPort, hostIp)
            } catch (err) {
              logTunnelIgnored("nonFatal", err)
            }
          },
          onFrame: (wireFrame) => {
            self.handleEncryptedWireFrame(wireFrame, self.invite, 1)
          },
          onConnected: () => {
            Deferred.doneUnsafe(utpReadyDeferred, Exit.succeed(true))
          }
        })

        self.p2pSock = sock
        self.p2pUtp = utpPeer
        sock.on("message", (msg) => {
          if (self.closed || self.p2pUtp !== utpPeer) return
          // Ignore stale P2P1 echoes; pass BEP 29 uTP datagrams to UtpFramedPeer
          if (
            msg.length === 36 &&
            msg[0] === 0x50 &&
            msg[1] === 0x32 &&
            msg[2] === 0x50 &&
            msg[3] === 0x31
          ) {
            return
          }
          utpPeer.onUdpPacket(msg)
        })
        sock.on("error", () => {
          if (self.p2pStatus === "direct_udp") {
            self.fallbackToRelay("udp_socket_error")
          }
        })

        const tickLoop = TunnelEffect.sleep(Duration.millis(25)).pipe(
          TunnelEffect.andThen(
            TunnelEffect.sync(() => {
              if (self.closed || self.p2pUtp !== utpPeer) return
              utpPeer.tick()
            }).pipe(TunnelEffect.repeat(Schedule.spaced(Duration.millis(25))))
          ),
          TunnelEffect.ignore
        )
        self.p2pTickFiber = yield* TunnelEffect.forkIn(tickLoop, self.transportScope)
        utpPeer.startConnect()

        const utpOpt = yield* Deferred.await(utpReadyDeferred).pipe(
          TunnelEffect.timeoutOption(Duration.millis(timeoutMs))
        )
        const utpConnected = Option.isSome(utpOpt) && utpOpt.value
        if (!utpConnected) {
          self.teardownDirectUdp()
          self.p2pStatus = "relay"
          self.p2pPeer = null
          return {
            upgraded: false,
            status: "relay" as const,
            reason: "utp_handshake_timeout_fallback_relay"
          }
        }

        keepSocketOpen = true
        self.p2pStatus = "direct_udp"
        self.p2pPeer = { ip: hostIp, port: hostPort }
        self.p2pRttMs = verified.rttMs
        self.p2pUpgradedAtMs = self.clock.currentTimeMillisUnsafe()
        return {
          upgraded: true,
          status: "direct_udp" as const,
          rttMs: verified.rttMs,
          peer: self.p2pPeer
        }
      }).pipe(
        TunnelEffect.catch((err) =>
          TunnelEffect.sync((): RemoteTunnelP2pResult => {
            self.teardownDirectUdp()
            self.p2pStatus = "relay"
            self.p2pPeer = null
            self.p2pRttMs = undefined
            return {
              upgraded: false,
              status: "relay",
              reason: err instanceof Error ? err.message : String(err)
            }
          })
        ),
        TunnelEffect.ensuring(
          TunnelEffect.sync(() => {
            if (!keepSocketOpen) {
              try {
                sock.close()
              } catch (err) {
                logTunnelIgnored("nonFatal", err)
              }
            }
          })
        )
      )
    })
  }

  /**
   * Accountless P2P Direct-UDP upgrade & real BEP 29 uTP data migration (#14442 Wave P2).
   * - Optionally discovers reflexive external `(ip, port)` via Wave P1 Relay QAD (`QAD1`->`QAD2`).
   * - Verifies bidirectional direct UDP reachability via HMAC-SHA256 session-key `P2P1` probes.
   * - Keeps the UDP socket open and completes a BEP 29 uTP handshake (`ST_SYN`/`ST_STATE`)
   *   so live `HTUN_MSG_DATA` (`REQ_HEAD`/`REQ_BODY`/`RESP_HEAD`/`RESP_BODY`) migrates off the
   *   WS relay while the WS relay stays warm as automatic `Backup` failover.
   */
  async attemptP2pDirectUdpUpgrade(opts?: {
    readonly advertiseIp?: string | undefined
    readonly udpProbeAddr?: { readonly ip: string; readonly port: number } | undefined
    readonly timeoutMs?: number | undefined
    readonly probeTargetPortOverride?: number | undefined
  }): Promise<RemoteTunnelP2pResult> {
    return TunnelEffect.runPromise(this.attemptP2pDirectUdpUpgradeEffect(opts))
  }

  /**
   * Fails back immediately from Direct-UDP uTP to the warm WS relay, notifying the host of the
   * exact `udpLastRxSeq` so any un-delivered direct frames are replayed in order with 0 lost tokens.
   */
  fallbackToRelay(reason = "udp_path_lost"): void {
    const wasDirect = this.p2pStatus === "direct_udp"
    this.teardownDirectUdp()
    this.p2pStatus = "relay"
    this.p2pPeer = null
    this.p2pRttMs = undefined
    if (wasDirect && !this.closed && this.ws.readyState === WebSocket.OPEN) {
      try {
        const payload = Buffer.from(
          JSON.stringify({
            reason,
            lastUdpRxSeq: Number(this.udpLastRxSeq)
          }),
          "utf8"
        )
        this.sendEncryptedFrameOnPath(0, HTUN_FT_P2P_FALLBACK, 0, payload, 0)
      } catch (err) { logTunnelIgnored("nonFatal", err) }
    }
  }

  private teardownDirectUdp(): void {
    if (this.p2pTickFiber) {
      const f = this.p2pTickFiber
      this.p2pTickFiber = null
      TunnelEffect.runFork(Fiber.interrupt(f))
    }
    this.p2pUtp = null
    if (this.p2pSock) {
      try {
        this.p2pSock.close()
      } catch (err) { logTunnelIgnored("nonFatal", err) }
      this.p2pSock = null
    }
  }

  private sendEncryptedFrameOnPath(
    streamId: number,
    frameType: number,
    flags: number,
    payload: Uint8Array,
    pathId: 0 | 1
  ): boolean {
    if (this.closed) {
      throw new Error("Cloud GPU E2EE tunnel is closed.")
    }
    const seq = pathId === 1 ? (this.udpTxSeq += 1n) : (this.txSeq += 1n)
    const wire = sealTunnelWireFrame(
      this.c2hKey,
      pathId,
      seq,
      streamId,
      frameType,
      flags,
      payload
    )

    if (pathId === 1) {
      if (!this.p2pUtp || !this.p2pUtp.isConnected()) {
        return false
      }
      const ok = this.p2pUtp.sendFrame(wire)
      if (ok) {
        this.directUdpTxFrames += 1
        if (frameType !== HTUN_FT_REKEY && frameType !== HTUN_FT_REKEY_ACK) {
          this.rekeyBytes += wire.byteLength
        }
      }
      return ok
    }
    this.ws.send(wire)
    this.relayTxFrames += 1
    if (frameType !== HTUN_FT_REKEY && frameType !== HTUN_FT_REKEY_ACK) {
      this.rekeyBytes += wire.byteLength
    }
    if (
      this.p2pUpgradedAtMs !== null &&
      this.p2pStatus === "direct_udp" &&
      (frameType === HTUN_FT_REQ_HEAD ||
        frameType === HTUN_FT_REQ_BODY ||
        frameType === HTUN_FT_RESP_HEAD ||
        frameType === HTUN_FT_RESP_BODY)
    ) {
      this.relayDataFramesAfterUpgrade += 1
    }
    return true
  }

  private sendEncryptedFrame(
    streamId: number,
    frameType: number,
    flags: number,
    payload: Uint8Array
  ): void {
    let sent = false
    if (this.p2pStatus === "direct_udp" && this.p2pUtp?.isConnected()) {
      if (this.sendEncryptedFrameOnPath(streamId, frameType, flags, payload, 1)) {
        sent = true
      } else {
        this.fallbackToRelay("utp_send_failed")
      }
    }
    if (!sent) {
      this.sendEncryptedFrameOnPath(streamId, frameType, flags, payload, 0)
    }
    if (
      frameType !== HTUN_FT_REKEY &&
      frameType !== HTUN_FT_REKEY_ACK &&
      this.shouldInitiateRekey()
    ) {
      this.initiateRekey()
    }
  }

  private handleEncryptedWireFrame(
    wire: Buffer,
    invite: QCloudTunnelInvite,
    pathId: 0 | 1
  ): void {
    if (this.closed) return
    const expectedMsg = pathId === 1 ? HTUN_MSG_DATA_UDP : HTUN_MSG_DATA
    if (wire.length < 35 || wire[0] !== expectedMsg) {
      if (pathId === 0) this.handleTransportClosed("protocol_error")
      return
    }
    const seq = wire.readBigUInt64BE(1)
    if (pathId === 1) {
      if (seq <= this.udpLastRxSeq) return
    } else {
      if (seq <= this.lastRxSeq) {
        this.handleTransportClosed("replay_seq_error")
        return
      }
    }
    let inner: Buffer
    try {
      inner = openTunnelWireFrame(this.h2cKey, pathId, seq, wire)
    } catch {
      if (pathId === 0) this.handleTransportClosed("aead_auth_failed")
      return
    }
    if (pathId === 1) {
      this.udpLastRxSeq = seq
      this.directUdpRxFrames += 1
    } else {
      this.lastRxSeq = seq
      this.relayRxFrames += 1
    }
    if (inner.length < 10) {
      if (pathId === 0) this.handleTransportClosed("truncated_frame")
      return
    }
    const streamId = inner.readUInt32BE(0)
    const frameType = inner[4]!
    const flags = inner[5]!
    const plen = inner.readUInt32BE(6)
    if (plen !== inner.length - 10) {
      if (pathId === 0) this.handleTransportClosed("bad_frame_length")
      return
    }
    if (
      pathId === 0 &&
      this.p2pUpgradedAtMs !== null &&
      this.p2pStatus === "direct_udp" &&
      (frameType === HTUN_FT_RESP_HEAD || frameType === HTUN_FT_RESP_BODY)
    ) {
      this.relayDataFramesAfterUpgrade += 1
    }
    const payload = inner.subarray(10)

    if (frameType === HTUN_FT_REKEY) {
      if (payload.byteLength !== 4) {
        this.handleTransportClosed("invalid_rekey_frame")
        return
      }
      const reqEpoch = payload.readUInt32BE(0)
      if (this.rekeyInFlight) {
        // Simultaneous crossing REKEY(nextEpoch): client TX already switched; finish RX switch.
        if (reqEpoch !== this.pendingRekeyEpoch || !this.pendingNextH2cKey) {
          this.handleTransportClosed("rekey_epoch_mismatch")
          return
        }
        this.h2cKey.fill(0)
        this.h2cKey = this.pendingNextH2cKey
        this.pendingNextH2cKey = null
        this.rekeyInFlight = false
        this.pendingRekeyEpoch = 0
        this.rekeyEpoch = reqEpoch
        this.rekeyCount += 1
        if (this.shouldInitiateRekey()) {
          this.initiateRekey()
        }
        return
      }
      if (reqEpoch === 0 || reqEpoch !== this.rekeyEpoch + 1) {
        this.handleTransportClosed("rekey_epoch_mismatch")
        return
      }
      const next = deriveTunnelRekeyKeys(this.c2hKey, this.h2cKey, this.sessionId, reqEpoch)
      // Acknowledge under CURRENT c2hKey before switching both directions and zeroizing old keys!
      try {
        this.sendEncryptedFrame(0, HTUN_FT_REKEY_ACK, 0, payload)
      } catch {
        next.c2hKey.fill(0)
        next.h2cKey.fill(0)
        this.handleTransportClosed("rekey_ack_send_failed")
        return
      }
      this.c2hKey.fill(0)
      this.h2cKey.fill(0)
      this.c2hKey = next.c2hKey
      this.h2cKey = next.h2cKey
      this.rekeyEpoch = reqEpoch
      this.rekeyCount += 1
      this.rekeyBytes = 0
      this.rekeyStartedAtMs = this.clock.currentTimeMillisUnsafe()
      return
    }
    if (frameType === HTUN_FT_REKEY_ACK) {
      if (payload.byteLength !== 4) {
        this.handleTransportClosed("invalid_rekey_ack_frame")
        return
      }
      const ackEpoch = payload.readUInt32BE(0)
      if (!this.rekeyInFlight || ackEpoch !== this.pendingRekeyEpoch || !this.pendingNextH2cKey) {
        this.handleTransportClosed("rekey_ack_epoch_mismatch")
        return
      }
      this.h2cKey.fill(0)
      this.h2cKey = this.pendingNextH2cKey
      this.pendingNextH2cKey = null
      this.rekeyInFlight = false
      this.pendingRekeyEpoch = 0
      this.rekeyEpoch = ackEpoch
      this.rekeyCount += 1
      if (this.shouldInitiateRekey()) {
        this.initiateRekey()
      }
      return
    }

    this.rekeyBytes += wire.byteLength

    if (frameType === HTUN_FT_PONG) {
      this.lastPongAtMs = this.clock.currentTimeMillisUnsafe()
      if (this.shouldInitiateRekey()) {
        this.initiateRekey()
      }
      return
    }
    if (frameType === HTUN_FT_PING) {
      try {
        this.sendEncryptedFrame(0, HTUN_FT_PONG, 0, payload)
      } catch (err) { logTunnelIgnored("nonFatal", err) }
      return
    }
    if (frameType === HTUN_FT_P2P_ANSWER) {
      const waiter = this.p2pAnswerDeferred
      if (waiter) {
        this.p2pAnswerDeferred = null
        try {
          const parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>
          Deferred.doneUnsafe(waiter, Exit.succeed(parsed))
        } catch (err) {
          logTunnelIgnored("p2pAnswerJson", err)
          Deferred.doneUnsafe(waiter, Exit.succeed({ ok: false, code: "bad_p2p_answer_json" }))
        }
      }
      return
    }
    if (frameType === HTUN_FT_HOST_TELEMETRY) {
      try {
        const parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>
        this.telemetry = parseHostTelemetry(
          parsed,
          invite,
          this.verifyAttestationQuote,
          this.requireHardwareAttestation,
          this.teeVerificationOptions
        )
        this.onTelemetry?.(this.telemetry)
      } catch (err) {
        // Forged or unbound attestation in a subsequent telemetry push tears down the tunnel!
        this.handleTransportClosed(
          err instanceof Error ? err.message : "attestation_verification_failed"
        )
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
      } catch (err) { logTunnelIgnored("nonFatal", err) }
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
      Deferred.doneUnsafe(st.headDeferred, Exit.succeed(new Response(bodyStream, { status, headers })))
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
          } catch (err) { logTunnelIgnored("nonFatal", err) }
        } else {
          st.bufferedChunks.push(copy)
        }
      }
      if (endNow) {
        st.ended = true
        if (st.controller) {
          try {
            st.controller.close()
          } catch (err) { logTunnelIgnored("nonFatal", err) }
        }
        this.cleanupStreamMap(streamId, st)
      }
    }
    if (this.shouldInitiateRekey()) {
      try {
        this.initiateRekey()
      } catch (err) { logTunnelIgnored("nonFatal", err) }
    }
  }

  private cleanupStreamMap(streamId: number, st: ActiveStreamState): void {
    this.streams.delete(streamId)
    if (st.requestId && this.streamIdByRequestId.get(st.requestId) === streamId) {
      this.streamIdByRequestId.delete(st.requestId)
    }
    st.cleanupAbort?.()
    st.cleanupAbort = undefined
  }

  cancelStream(streamId: number): boolean {
    const st = this.streams.get(streamId)
    if (!st) return false
    this.cleanupStreamMap(streamId, st)
    if (!this.closed) {
      // Dual-path preemption: fire CANCEL_STREAM on BOTH direct UDP (if active) AND warm WS relay!
      if (this.p2pStatus === "direct_udp" && this.p2pUtp?.isConnected()) {
        try {
          this.sendEncryptedFrameOnPath(streamId, HTUN_FT_CANCEL_STREAM, 0, Buffer.alloc(0), 1)
        } catch (err) { logTunnelIgnored("nonFatal", err) }
      }
      try {
        this.sendEncryptedFrameOnPath(streamId, HTUN_FT_CANCEL_STREAM, 0, Buffer.alloc(0), 0)
      } catch (err) { logTunnelIgnored("nonFatal", err) }
    }
    const abortErr = new RemoteTunnelTransportError({ message: "stream_cancelled" })
    if (!st.headResolved) {
      st.headResolved = true
      Deferred.doneUnsafe(st.headDeferred, Exit.fail(abortErr))
    } else if (st.controller && !st.ended) {
      st.ended = true
      try {
        st.controller.error(abortErr)
      } catch (err) { logTunnelIgnored("nonFatal", err) }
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
   * Fiber-native multiplexed HTTP/SSE `fetch` tunneling every request through ChaCha20-Poly1305.
   */
  fetchEffect(
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ): TunnelEffect.Effect<Response, RemoteTunnelTransportError> {
    const self = this
    return TunnelEffect.gen(function* () {
      if (self.closed) {
        return yield* TunnelEffect.fail(
          new RemoteTunnelTransportError({ message: "Cloud GPU E2EE tunnel is closed." })
        )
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
            const rawBody = init.body
            bodyBytes = yield* TunnelEffect.tryPromise({
              try: async () => new Uint8Array(await new Response(rawBody).arrayBuffer()),
              catch: (err) => toTunnelError(err)
            })
          }
        } else if (input instanceof Request) {
          const reqInput = input
          bodyBytes = yield* TunnelEffect.tryPromise({
            try: async () => new Uint8Array(await reqInput.clone().arrayBuffer()),
            catch: (err) => toTunnelError(err)
          })
        }
      }

      const streamId = self.nextStreamId
      self.nextStreamId = self.nextStreamId >= 0x7fff_ffff ? 1 : self.nextStreamId + 1

      const signal = init?.signal ?? req.signal
      if (signal?.aborted) {
        return yield* TunnelEffect.fail(
          new RemoteTunnelTransportError({
            message: "Request aborted before entering Cloud GPU E2EE tunnel."
          })
        )
      }

      const headPayload = Buffer.from(
        JSON.stringify({
          method,
          path: parsedUrl.pathname,
          headers: headersObj
        }),
        "utf8"
      )

      const headDeferred = yield* Deferred.make<Response, RemoteTunnelTransportError>()
      const onAbort = (): void => {
        self.cancelStream(streamId)
      }
      const state: ActiveStreamState = {
        streamId,
        requestId,
        headDeferred,
        headResolved: false,
        controller: null,
        bufferedChunks: [],
        ended: false,
        errored: null,
        cleanupAbort: signal ? () => signal.removeEventListener("abort", onAbort) : undefined
      }
      self.streams.set(streamId, state)
      if (requestId) {
        self.streamIdByRequestId.set(requestId, streamId)
      }
      signal?.addEventListener("abort", onAbort, { once: true })

      try {
        const hasBody = bodyBytes.byteLength > 0
        self.sendEncryptedFrame(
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
            self.sendEncryptedFrame(
              streamId,
              HTUN_FT_REQ_BODY,
              isLast ? HTUN_FLAG_END_STREAM : 0,
              bodyBytes.subarray(off, end)
            )
            off = end
          }
        }
      } catch (err) {
        self.cleanupStreamMap(streamId, state)
        const sendErr = toTunnelError(err)
        Deferred.doneUnsafe(headDeferred, Exit.fail(sendErr))
        return yield* TunnelEffect.fail(sendErr)
      }

      return yield* Deferred.await(headDeferred).pipe(
        TunnelEffect.onInterrupt(() =>
          TunnelEffect.sync(() => {
            self.cancelStream(streamId)
          })
        )
      )
    })
  }

  /**
   * Multiplexed HTTP/SSE `fetch` implementation tunneling every request through ChaCha20-Poly1305.
   */
  readonly fetchImpl: typeof fetch = (input, init) =>
    TunnelEffect.runPromise(this.fetchEffect(input, init))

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
    const started = await startRemoteTunnelLoopbackBridge(this.virtualOrigin, this.fetchImpl)
    this.bridgeServer = started.server
    this.bridgeBaseUrl = started.baseUrl
    this.bridgeToken = started.token
    return {
      baseUrl: this.bridgeBaseUrl,
      authHeaderName: "x-oa-bridge-token",
      authToken: this.bridgeToken
    }
  }

  private handleTransportClosed(reason: string): void {
    if (this.closed) return
    this.closed = true
    if (this.p2pAnswerDeferred) {
      const waiter = this.p2pAnswerDeferred
      this.p2pAnswerDeferred = null
      Deferred.doneUnsafe(waiter, Exit.succeed({ ok: false, reason }))
    }
    this.teardownDirectUdp()
    this.p2pRttMs = undefined
    TunnelEffect.runFork(Scope.close(this.transportScope, Exit.void).pipe(TunnelEffect.ignore))
    this.c2hKey.fill(0)
    this.h2cKey.fill(0)
    this.pendingNextH2cKey?.fill(0)
    this.pendingNextH2cKey = null
    const err = new RemoteTunnelTransportError({
      message: `Cloud GPU E2EE tunnel closed (${reason}).`
    })
    for (const [, st] of this.streams) {
      st.cleanupAbort?.()
      st.cleanupAbort = undefined
      if (!st.headResolved) {
        st.headResolved = true
        Deferred.doneUnsafe(st.headDeferred, Exit.fail(err))
      } else if (st.controller && !st.ended) {
        st.ended = true
        try {
          st.controller.error(err)
        } catch (err) { logTunnelIgnored("nonFatal", err) }
      }
    }
    this.streams.clear()
    this.streamIdByRequestId.clear()
    if (this.bridgeServer) {
      try {
        this.bridgeServer.close()
      } catch (err) { logTunnelIgnored("nonFatal", err) }
      this.bridgeServer = null
      this.bridgeBaseUrl = null
      this.bridgeToken = null
    }
    this.onClose?.(reason)
  }

  closeEffect(): TunnelEffect.Effect<void> {
    const self = this
    return TunnelEffect.gen(function* () {
      self.close()
      yield* Scope.close(self.transportScope, Exit.void).pipe(TunnelEffect.ignore)
    })
  }

  close(): void {
    if (!this.closed) {
      try {
        this.ws.close(1000, "client_disconnect")
      } catch (err) { logTunnelIgnored("nonFatal", err) }
      this.handleTransportClosed("client_disconnect")
    }
  }
}

export const connectRemoteTunnelInviteEffect = (
  oat1Invite: string,
  opts?: ConnectRemoteTunnelOptions
): TunnelEffect.Effect<RemoteTunnelTransport, RemoteTunnelTransportError> =>
  RemoteTunnelTransport.connectEffect(oat1Invite, opts)

export const connectRemoteTunnelInvite = (
  oat1Invite: string,
  opts?: ConnectRemoteTunnelOptions
): Promise<RemoteTunnelTransport> => RemoteTunnelTransport.connect(oat1Invite, opts)
