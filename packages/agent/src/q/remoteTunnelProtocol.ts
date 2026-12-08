// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — tunnel wire constants, types, and WebSocket/UDP Effect primitives)
import type dgram from "node:dgram"
import { Data, Deferred, Duration, Effect as TunnelEffect, Exit, Option } from "effect"
import type {
  RemoteTunnelAttestationQuoteVerifier,
  RemoteTunnelHostTelemetry
} from "./remoteTunnelAttestation.ts"
import type { VerifyHardwareTeeQuoteOptions } from "./teeQuoteVerifier.ts"

export const HTUN_FT_REQ_HEAD = 0x01
export const HTUN_FT_REQ_BODY = 0x02
export const HTUN_FT_RESP_HEAD = 0x03
export const HTUN_FT_RESP_BODY = 0x04
export const HTUN_FT_CANCEL_STREAM = 0x05
export const HTUN_FT_PING = 0x06
export const HTUN_FT_PONG = 0x07
export const HTUN_FT_HOST_TELEMETRY = 0x08
export const HTUN_FT_P2P_OFFER = 0x09
export const HTUN_FT_P2P_ANSWER = 0x0a
export const HTUN_FT_P2P_FALLBACK = 0x0b
export const HTUN_FT_REKEY = 0x0c
export const HTUN_FT_REKEY_ACK = 0x0d

export const HTUN_FLAG_END_STREAM = 0x01
export const HTUN_REQ_CHUNK_BYTES = 16_384
export const HTUN_KEEPALIVE_MS = 15_000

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

export const toTunnelError = (err: unknown): RemoteTunnelTransportError =>
  err instanceof RemoteTunnelTransportError
    ? err
    : new RemoteTunnelTransportError({
        message: err instanceof Error ? err.message : String(err),
        cause: err
      })

export interface ActiveStreamState {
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

export const bindUdpSocketEffect = (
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

export const logTunnelIgnored = (context: string, err: unknown): void => {
  TunnelEffect.runFork(
    TunnelEffect.logDebug(`RemoteTunnelTransport.${context}`, {
      reason: err instanceof Error ? err.message : String(err)
    })
  )
}

export interface TunnelHandshakeReader {
  readonly pendingMessages: Array<Buffer>
  readonly onHandshakeMessage: (ev: MessageEvent) => void
  readonly onHandshakeClose: () => void
  readonly waitNextMessageEffect: (
    ms: number
  ) => TunnelEffect.Effect<Buffer, RemoteTunnelTransportError>
}

export const createTunnelHandshakeReader = (ws: WebSocket): TunnelHandshakeReader => {
  const pendingMessages: Array<Buffer> = []
  let nextWaiter: Deferred.Deferred<Buffer, RemoteTunnelTransportError> | null = null

  const onHandshakeMessage = (ev: MessageEvent): void => {
    const buf = Buffer.from(ev.data as ArrayBuffer)
    if (nextWaiter) {
      const w = nextWaiter
      nextWaiter = null
      Deferred.doneUnsafe(w, Exit.succeed(buf))
    } else {
      pendingMessages.push(buf)
    }
  }
  const onHandshakeClose = (): void => {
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

  return { pendingMessages, onHandshakeMessage, onHandshakeClose, waitNextMessageEffect }
}

export const openTunnelWebSocketEffect = (
  ws: WebSocket,
  relayLabel: string,
  timeoutMs: number
): TunnelEffect.Effect<void, RemoteTunnelTransportError> =>
  TunnelEffect.gen(function* () {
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
              message: `Failed to connect to tunnel relay ${relayLabel} (already claimed or unreachable).`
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
          message: `Timed out connecting to tunnel relay ${relayLabel}.`
        })
      )
    }
  })
