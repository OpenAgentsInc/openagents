/**
 * ACP transport barrel exports + deterministic in-memory transport pair for tests.
 */
import type * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"

import { AcpTransportError } from "../errors.ts"
import type { AcpTransport, JsonRpcMessage } from "../rpc.ts"

export type { AcpTransport } from "../rpc.ts"
export {
  DEFAULT_GRACEFUL_SHUTDOWN_MS,
  DEFAULT_MAX_LINE_BYTES,
  DEFAULT_MAX_STDERR_BYTES,
  makeAcpStdioTransport,
  type AcpStdioTransport,
  type AcpStdioTransportOptions
} from "./stdio.ts"
export {
  ACP_CONNECTION_ID_HEADER,
  ACP_PROTOCOL_VERSION_HEADER,
  ACP_SESSION_ID_HEADER,
  AcpCookieJar,
  makeAcpHttpStreamTransport,
  type AcpHttpStreamTransport,
  type AcpHttpStreamTransportOptions,
  type ParsedSseEvent
} from "./http.ts"
export {
  makeAcpWebSocketTransport,
  type AcpWebSocketFactory,
  type AcpWebSocketLike,
  type AcpWebSocketTransport,
  type AcpWebSocketTransportOptions
} from "./ws.ts"

export interface MemoryAcpTransportPair {
  readonly client: AcpTransport
  readonly server: AcpTransport
}

/**
 * Creates a deterministic in-memory full-duplex pair of `AcpTransport`s.
 * Messages sent on `client` arrive on `server.incoming`, and vice versa.
 */
export const makeMemoryAcpTransportPair = (): Effect.Effect<MemoryAcpTransportPair> =>
  Effect.gen(function* () {
    const clientToServer = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>()
    const serverToClient = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>()
    let clientClosed = false
    let serverClosed = false

    const client: AcpTransport = {
      kind: "memory",
      send: (message) =>
        Effect.suspend(() => {
          if (clientClosed || serverClosed) {
            return Effect.fail(
              new AcpTransportError({
                transport: "memory",
                operation: "send",
                detail: "Cannot send message: memory transport is closed"
              })
            )
          }
          Queue.offerUnsafe(clientToServer, message)
          return Effect.void
        }),
      incoming: Stream.fromQueue(serverToClient),
      close: Effect.sync(() => {
        if (clientClosed) return
        clientClosed = true
        Queue.endUnsafe(clientToServer)
        Queue.endUnsafe(serverToClient)
      })
    }

    const server: AcpTransport = {
      kind: "memory",
      send: (message) =>
        Effect.suspend(() => {
          if (serverClosed || clientClosed) {
            return Effect.fail(
              new AcpTransportError({
                transport: "memory",
                operation: "send",
                detail: "Cannot send message: memory transport is closed"
              })
            )
          }
          Queue.offerUnsafe(serverToClient, message)
          return Effect.void
        }),
      incoming: Stream.fromQueue(clientToServer),
      close: Effect.sync(() => {
        if (serverClosed) return
        serverClosed = true
        Queue.endUnsafe(serverToClient)
        Queue.endUnsafe(clientToServer)
      })
    }

    return { client, server }
  })
