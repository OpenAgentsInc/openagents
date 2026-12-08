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
          return Queue.offer(clientToServer, message).pipe(Effect.asVoid)
        }),
      incoming: Stream.fromQueue(serverToClient),
      close: Effect.gen(function* () {
        if (clientClosed) return
        clientClosed = true
        yield* Queue.end(clientToServer)
        yield* Queue.end(serverToClient)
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
          return Queue.offer(serverToClient, message).pipe(Effect.asVoid)
        }),
      incoming: Stream.fromQueue(clientToServer),
      close: Effect.gen(function* () {
        if (serverClosed) return
        serverClosed = true
        yield* Queue.end(serverToClient)
        yield* Queue.end(clientToServer)
      })
    }

    return { client, server }
  })
