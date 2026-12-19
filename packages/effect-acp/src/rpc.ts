/**
 * Scope-managed bidirectional JSON-RPC 2.0 connection over an abstract `AcpTransport`.
 *
 * Features:
 *   - Monotonic int32 request IDs (plus optional custom string/number IDs for TCK probes)
 *   - Per-request and default timeouts with automatic `$/cancel_request` notification
 *   - Effect fiber interruption -> automatic `$/cancel_request` notification
 *   - Bidirectional server->client request routing (for `session/request_permission`,
 *     `elicitation/create`, `mcp/message`, `fs/*`, `terminal/*`, extensions)
 *   - Incoming `$/cancel_request` interrupts matching in-flight incoming request fibers
 *   - Broadcast notification `PubSub` + synchronous listener hook (zero ordering races)
 */
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as PubSub from "effect/PubSub"
import * as Ref from "effect/Ref"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { PROTOCOL_METHODS } from "./_generated/meta.gen.ts"
import {
  AcpCancelledError,
  AcpProtocolError,
  AcpTimeoutError,
  AcpTransportError,
  fromJsonRpcError,
  toJsonRpcErrorObject,
  type AcpError,
  type AcpRequestId,
  type JsonRpcErrorObject
} from "./errors.ts"

// ---- JSON-RPC 2.0 Wire Shapes ----

export interface JsonRpcRequest {
  readonly jsonrpc: "2.0"
  readonly id: AcpRequestId
  readonly method: string
  readonly params?: unknown
}

export interface JsonRpcNotification {
  readonly jsonrpc: "2.0"
  readonly method: string
  readonly params?: unknown
}

export interface JsonRpcSuccessResponse {
  readonly jsonrpc: "2.0"
  readonly id: AcpRequestId | null
  readonly result: unknown
}

export interface JsonRpcErrorResponse {
  readonly jsonrpc: "2.0"
  readonly id: AcpRequestId | null
  readonly error: JsonRpcErrorObject
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse

// ---- Abstract ACP Transport ----

export interface AcpTransport {
  readonly kind: "stdio" | "http" | "ws" | "memory"
  readonly send: (message: JsonRpcMessage) => Effect.Effect<void, AcpTransportError>
  readonly incoming: Stream.Stream<JsonRpcMessage, AcpTransportError>
  readonly close: Effect.Effect<void>
  readonly openSessionStream?: ((sessionId: string) => Effect.Effect<void, AcpTransportError>) | undefined
  readonly closeSessionStream?: ((sessionId: string) => Effect.Effect<void>) | undefined
  readonly getConnectionId?: (() => string | undefined) | undefined
  readonly getStderr?: (() => string) | undefined
  readonly getExitError?: (() => AcpTransportError | undefined) | undefined
  readonly awaitExitError?: ((graceMs?: number) => Effect.Effect<AcpTransportError | undefined>) | undefined
}

// ---- Wire Type Guards & Parsing ----

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const isValidJsonRpcId = (value: unknown): value is AcpRequestId =>
  typeof value === "string" || (typeof value === "number" && Number.isInteger(value))

export const isJsonRpcRequest = (msg: JsonRpcMessage): msg is JsonRpcRequest =>
  "method" in msg && "id" in msg && msg.id !== undefined

export const isJsonRpcNotification = (msg: JsonRpcMessage): msg is JsonRpcNotification =>
  "method" in msg && !("id" in msg)

export const isJsonRpcErrorResponse = (msg: JsonRpcMessage): msg is JsonRpcErrorResponse =>
  !("method" in msg) && "error" in msg

export const isJsonRpcSuccessResponse = (msg: JsonRpcMessage): msg is JsonRpcSuccessResponse =>
  !("method" in msg) && "result" in msg

export const isJsonRpcResponse = (msg: JsonRpcMessage): msg is JsonRpcResponse =>
  !("method" in msg) && ("result" in msg || "error" in msg)

export type ParsedJsonRpcFrame =
  | { readonly kind: "message"; readonly message: JsonRpcMessage }
  | { readonly kind: "batch" }
  | { readonly kind: "invalid"; readonly reason: string }
  | { readonly kind: "parse_error"; readonly reason: string; readonly cause: unknown }

export const parseJsonRpcText = (raw: string): ParsedJsonRpcFrame => {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (cause) {
    return {
      kind: "parse_error",
      reason: cause instanceof Error ? cause.message : "Invalid JSON",
      cause
    }
  }
  return validateJsonRpcValue(parsed)
}

export const validateJsonRpcValue = (value: unknown): ParsedJsonRpcFrame => {
  if (Array.isArray(value)) {
    return { kind: "batch" }
  }
  if (!isRecord(value)) {
    return { kind: "invalid", reason: "JSON-RPC message must be a JSON object" }
  }
  if (value["jsonrpc"] !== "2.0") {
    return { kind: "invalid", reason: 'JSON-RPC message must carry jsonrpc: "2.0"' }
  }

  const hasMethod = typeof value["method"] === "string"
  const hasId = "id" in value && value["id"] !== undefined

  if (hasMethod) {
    const method = value["method"] as string
    if (hasId) {
      if (!isValidJsonRpcId(value["id"])) {
        return { kind: "invalid", reason: "JSON-RPC request id must be a string or integer" }
      }
      return {
        kind: "message",
        message: {
          jsonrpc: "2.0",
          id: value["id"],
          method,
          ...("params" in value ? { params: value["params"] } : {})
        }
      }
    }
    return {
      kind: "message",
      message: {
        jsonrpc: "2.0",
        method,
        ...("params" in value ? { params: value["params"] } : {})
      }
    }
  }

  const hasResult = "result" in value
  const hasError = "error" in value
  if (hasResult === hasError) {
    return {
      kind: "invalid",
      reason: "JSON-RPC response must contain exactly one of 'result' or 'error'"
    }
  }

  const rawId = value["id"]
  if (rawId !== null && !isValidJsonRpcId(rawId)) {
    return { kind: "invalid", reason: "JSON-RPC response id must be string, integer, or null" }
  }

  if (hasError) {
    const errObj = value["error"]
    if (
      !isRecord(errObj) ||
      typeof errObj["code"] !== "number" ||
      !Number.isInteger(errObj["code"]) ||
      typeof errObj["message"] !== "string"
    ) {
      return {
        kind: "invalid",
        reason: "JSON-RPC error object must contain integer 'code' and string 'message'"
      }
    }
    return {
      kind: "message",
      message: {
        jsonrpc: "2.0",
        id: rawId as AcpRequestId | null,
        error: {
          code: errObj["code"],
          message: errObj["message"],
          ...("data" in errObj ? { data: errObj["data"] } : {})
        }
      }
    }
  }

  if (rawId === null) {
    return { kind: "invalid", reason: "JSON-RPC success response id cannot be null" }
  }

  return {
    kind: "message",
    message: {
      jsonrpc: "2.0",
      id: rawId,
      result: value["result"]
    }
  }
}

export const makeBatchRejectedErrorResponse = (): JsonRpcErrorResponse => ({
  jsonrpc: "2.0",
  id: null,
  error: {
    code: -32600,
    message: "Invalid Request: JSON-RPC batches are not supported in ACP"
  }
})

// ---- Request Handler Types ----

export interface AcpRpcRequestContext {
  readonly requestId: AcpRequestId
  readonly method: string
}

export type AcpRpcRequestHandler = (
  params: unknown,
  context: AcpRpcRequestContext
) => Effect.Effect<unknown, AcpError>

export type AcpRpcFallbackRequestHandler = (
  method: string,
  params: unknown,
  context: AcpRpcRequestContext
) => Effect.Effect<unknown, AcpError>

export interface AcpRpcRequestOptions {
  readonly timeoutMs?: number | undefined
  readonly requestId?: AcpRequestId | undefined
}

export interface AcpRpcConnectionOptions {
  readonly defaultTimeoutMs?: number | undefined
  readonly onIncomingNotification?: ((notification: JsonRpcNotification) => Effect.Effect<void>) | undefined
  readonly onTransportClosed?: ((error?: AcpTransportError) => Effect.Effect<void>) | undefined
}

export interface AcpRpcConnection {
  readonly transport: AcpTransport
  readonly request: (
    method: string,
    params?: unknown,
    options?: AcpRpcRequestOptions
  ) => Effect.Effect<unknown, AcpError>
  readonly notify: (method: string, params?: unknown) => Effect.Effect<void, AcpTransportError>
  readonly sendResponse: (response: JsonRpcResponse) => Effect.Effect<void, AcpTransportError>
  readonly registerRequestHandler: (
    method: string,
    handler: AcpRpcRequestHandler
  ) => Effect.Effect<() => void>
  readonly setFallbackRequestHandler: (
    handler: AcpRpcFallbackRequestHandler | undefined
  ) => Effect.Effect<void>
  readonly notifications: Stream.Stream<JsonRpcNotification>
  readonly subscribeNotifications: Effect.Effect<
    PubSub.Subscription<JsonRpcNotification>,
    never,
    Scope.Scope
  >
  readonly addNotificationListener: (listener: (notification: JsonRpcNotification) => void) => () => void
  readonly close: Effect.Effect<void>
}

// ---- Implementation ----

const DEFAULT_RPC_TIMEOUT_MS = 30_000

const requestIdKey = (id: AcpRequestId): string => `${typeof id}:${String(id)}`

interface PendingOutgoingRequest {
  readonly method: string
  readonly id: AcpRequestId
  readonly deferred: Deferred.Deferred<unknown, AcpError>
}

export const makeAcpRpcConnection = (
  transport: AcpTransport,
  options: AcpRpcConnectionOptions = {}
): Effect.Effect<AcpRpcConnection, never, Scope.Scope> =>
  Effect.gen(function* () {
    const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
    const nextIdRef = yield* Ref.make(1)
    const pendingOutgoing = new Map<string, PendingOutgoingRequest>()
    const handlers = new Map<string, AcpRpcRequestHandler>()
    interface InFlightIncomingEntry {
      readonly id: AcpRequestId
      fiber: Option.Option<Fiber.Fiber<void, never>>
      replied: boolean
    }
    const inFlightIncoming = new Map<string, InFlightIncomingEntry>()
    const notificationListeners = new Set<(notification: JsonRpcNotification) => void>()
    const notificationPubSub = yield* PubSub.unbounded<JsonRpcNotification>()
    let fallbackHandler: AcpRpcFallbackRequestHandler | undefined
    let closedError: AcpError | undefined
    let closed = false

    const failAllPending = (error: AcpError): Effect.Effect<void> =>
      Effect.gen(function* () {
        const entries = [...pendingOutgoing.values()]
        pendingOutgoing.clear()
        for (const entry of entries) {
          yield* Deferred.fail(entry.deferred, error)
        }
      })

    const sendCancelRequestBestEffort = (requestId: AcpRequestId): Effect.Effect<void> =>
      closed
        ? Effect.void
        : transport
            .send({
              jsonrpc: "2.0",
              method: PROTOCOL_METHODS.cancel_request,
              params: { requestId }
            })
            .pipe(Effect.ignore)

    const handleIncomingRequest = (msg: JsonRpcRequest): Effect.Effect<void, never, Scope.Scope> =>
      Effect.gen(function* () {
        const key = requestIdKey(msg.id)
        const handler = handlers.get(msg.method)

        if (!handler && !fallbackHandler) {
          yield* transport
            .send({
              jsonrpc: "2.0",
              id: msg.id,
              error: AcpProtocolError.methodNotFound(msg.method).toJsonRpcError()
            })
            .pipe(Effect.ignore)
          return
        }

        const entry: InFlightIncomingEntry = {
          id: msg.id,
          fiber: Option.none(),
          replied: false
        }
        inFlightIncoming.set(key, entry)

        const run = Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const ctx: AcpRpcRequestContext = { requestId: msg.id, method: msg.method }
            const eff = handler
              ? handler(msg.params, ctx)
              : fallbackHandler!(msg.method, msg.params, ctx)
            const exit = yield* Effect.exit(restore(eff))
            if (entry.replied) return
            entry.replied = true
            inFlightIncoming.delete(key)

            if (Exit.isSuccess(exit)) {
              yield* transport
                .send({
                  jsonrpc: "2.0",
                  id: msg.id,
                  result: exit.value ?? {}
                })
                .pipe(Effect.ignore)
              return
            }

            const cause = exit.cause
            if (Cause.hasInterruptsOnly(cause)) {
              if (!closed) {
                yield* transport
                  .send({
                    jsonrpc: "2.0",
                    id: msg.id,
                    error: new AcpCancelledError({
                      errorMessage: "Request cancelled",
                      method: msg.method,
                      requestId: msg.id
                    }).toJsonRpcError()
                  })
                  .pipe(Effect.ignore)
              }
              return
            }

            const failure = Cause.squash(cause)
            yield* transport
              .send({
                jsonrpc: "2.0",
                id: msg.id,
                error: toJsonRpcErrorObject(failure)
              })
              .pipe(Effect.ignore)
          })
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              inFlightIncoming.delete(key)
            })
          )
        )

        const fiber = yield* Effect.forkScoped(run)
        if (!entry.replied && inFlightIncoming.has(key)) {
          entry.fiber = Option.some(fiber)
        } else if (!entry.replied) {
          yield* Fiber.interrupt(fiber).pipe(Effect.forkScoped)
        }
      })

    const dispatchIncomingMessage = (msg: JsonRpcMessage): Effect.Effect<void, never, Scope.Scope> =>
      Effect.gen(function* () {
        if (isJsonRpcResponse(msg)) {
          if (msg.id === null) return
          const key = requestIdKey(msg.id)
          const pending = pendingOutgoing.get(key)
          if (!pending) return
          pendingOutgoing.delete(key)

          if (isJsonRpcErrorResponse(msg)) {
            yield* Deferred.fail(
              pending.deferred,
              fromJsonRpcError(msg.error, {
                method: pending.method,
                requestId: pending.id
              })
            )
          } else {
            yield* Deferred.succeed(pending.deferred, msg.result)
          }
          return
        }

        if (isJsonRpcRequest(msg)) {
          yield* handleIncomingRequest(msg)
          return
        }

        // Incoming notification
        if (msg.method === PROTOCOL_METHODS.cancel_request) {
          const params = isRecord(msg.params) ? msg.params : null
          const cancelTarget = params?.["requestId"]
          if (isValidJsonRpcId(cancelTarget)) {
            const key = requestIdKey(cancelTarget)
            const inFlight = inFlightIncoming.get(key)
            if (inFlight && !inFlight.replied) {
              inFlightIncoming.delete(key)
              if (Option.isSome(inFlight.fiber)) {
                yield* Fiber.interrupt(inFlight.fiber.value).pipe(Effect.forkScoped)
              }
            }
          }
          // Per ACP-JSONRPC-006 / ACP-CANCEL-211: notifications never receive responses
          return
        }

        for (const listener of [...notificationListeners]) {
          try {
            listener(msg)
          } catch {
            // Isolate listener failures from reader loop
          }
        }
        yield* PubSub.publish(notificationPubSub, msg)
        if (options.onIncomingNotification) {
          yield* options.onIncomingNotification(msg).pipe(Effect.ignore)
        }
      })

    // Background reader fiber consuming `transport.incoming`
    const readerFiber = yield* Effect.forkScoped(
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Stream.runForEach(transport.incoming, (msg) => dispatchIncomingMessage(msg))
        )

        if (!closed) {
          closed = true
          let transportErr: AcpTransportError
          if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
            const rawErr = Cause.squash(exit.cause)
            if (rawErr instanceof AcpTransportError) {
              transportErr = rawErr
            } else {
              const exitErr = transport.awaitExitError
                ? yield* transport.awaitExitError(250)
                : transport.getExitError?.()
              transportErr =
                exitErr ??
                (rawErr instanceof AcpTransportError
                  ? rawErr
                  : new AcpTransportError({
                      transport: transport.kind,
                      operation: "read",
                      detail: rawErr instanceof Error ? rawErr.message : String(rawErr),
                      cause: rawErr
                    }))
            }
          } else {
            const exitErr = transport.awaitExitError
              ? yield* transport.awaitExitError(250)
              : transport.getExitError?.()
            const stderr = transport.getStderr?.()
            transportErr =
              exitErr ??
              new AcpTransportError({
                transport: transport.kind,
                operation: "read",
                detail: "ACP transport stream closed before response arrived",
                ...(stderr ? { stderr } : {})
              })
          }
          closedError = transportErr
          yield* failAllPending(transportErr)
          yield* PubSub.shutdown(notificationPubSub)
          if (options.onTransportClosed) {
            yield* options.onTransportClosed(transportErr).pipe(Effect.ignore)
          }
        }
      })
    )

    const close: Effect.Effect<void> = Effect.gen(function* () {
      if (closed) return
      closed = true
      closedError = new AcpCancelledError({ errorMessage: "ACP connection closed" })
      yield* failAllPending(closedError)
      const incomingEntries = [...inFlightIncoming.values()]
      inFlightIncoming.clear()
      for (const entry of incomingEntries) {
        if (Option.isSome(entry.fiber)) {
          yield* Fiber.interrupt(entry.fiber.value).pipe(Effect.ignore)
        }
      }
      yield* PubSub.shutdown(notificationPubSub)
      yield* transport.close.pipe(Effect.ignore)
      yield* Fiber.interrupt(readerFiber).pipe(Effect.ignore)
    })

    yield* Effect.addFinalizer(() => close)

    const request = (
      method: string,
      params?: unknown,
      reqOptions?: AcpRpcRequestOptions
    ): Effect.Effect<unknown, AcpError> =>
      Effect.gen(function* () {
        if (closed) {
          return yield* Effect.fail(
            closedError ??
              new AcpTransportError({
                transport: transport.kind,
                operation: "request",
                detail: `Cannot send '${method}': ACP connection is closed`
              })
          )
        }

        const id: AcpRequestId =
          reqOptions?.requestId !== undefined
            ? reqOptions.requestId
            : yield* Ref.getAndUpdate(nextIdRef, (n) => (n >= 0x7fffffff ? 1 : n + 1))

        const key = requestIdKey(id)
        const deferred = yield* Deferred.make<unknown, AcpError>()
        pendingOutgoing.set(key, { method, id, deferred })

        const wireRequest: JsonRpcRequest = {
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {})
        }

        const sendExit = yield* Effect.exit(transport.send(wireRequest))
        if (Exit.isFailure(sendExit)) {
          pendingOutgoing.delete(key)
          const rawErr = Cause.squash(sendExit.cause)
          const exitErr =
            closedError instanceof AcpTransportError && closedError.operation === "exit"
              ? closedError
              : rawErr instanceof AcpTransportError && rawErr.operation === "exit"
                ? rawErr
                : transport.awaitExitError
                  ? yield* transport.awaitExitError(250)
                  : transport.getExitError?.()
          return yield* Effect.fail(
            exitErr ??
              (rawErr instanceof AcpTransportError
                ? rawErr
                : new AcpTransportError({
                    transport: transport.kind,
                    operation: "send",
                    detail: `Failed to send '${method}'`,
                    cause: rawErr
                  }))
          )
        }

        const timeoutMs = reqOptions?.timeoutMs ?? defaultTimeoutMs

        const awaitResult = Deferred.await(deferred).pipe(
          Effect.timeoutOption(Duration.millis(timeoutMs)),
          Effect.flatMap((opt) => {
            if (Option.isSome(opt)) {
              return Effect.succeed(opt.value)
            }
            if (pendingOutgoing.delete(key)) {
              return sendCancelRequestBestEffort(id).pipe(
                Effect.andThen(
                  Effect.fail(
                    new AcpTimeoutError({
                      method,
                      requestId: id,
                      timeoutMs
                    })
                  )
                )
              )
            }
            return Deferred.await(deferred)
          }),
          Effect.onInterrupt(() =>
            pendingOutgoing.delete(key) ? sendCancelRequestBestEffort(id) : Effect.void
          )
        )

        return yield* awaitResult
      })

    const notify = (method: string, params?: unknown): Effect.Effect<void, AcpTransportError> =>
      Effect.gen(function* () {
        if (closed) {
          const exitErr =
            closedError instanceof AcpTransportError && closedError.operation === "exit"
              ? closedError
              : transport.getExitError?.()
          return yield* Effect.fail(
            exitErr ??
              new AcpTransportError({
                transport: transport.kind,
                operation: "notify",
                detail: `Cannot send notification '${method}': ACP connection is closed`
              })
          )
        }
        yield* transport.send({
          jsonrpc: "2.0",
          method,
          ...(params !== undefined ? { params } : {})
        })
      })

    const sendResponse = (response: JsonRpcResponse): Effect.Effect<void, AcpTransportError> =>
      transport.send(response)

    const registerRequestHandler = (
      method: string,
      handler: AcpRpcRequestHandler
    ): Effect.Effect<() => void> =>
      Effect.sync(() => {
        handlers.set(method, handler)
        return () => {
          if (handlers.get(method) === handler) {
            handlers.delete(method)
          }
        }
      })

    const setFallbackRequestHandler = (
      handler: AcpRpcFallbackRequestHandler | undefined
    ): Effect.Effect<void> =>
      Effect.sync(() => {
        fallbackHandler = handler
      })

    const addNotificationListener = (
      listener: (notification: JsonRpcNotification) => void
    ): (() => void) => {
      notificationListeners.add(listener)
      return () => {
        notificationListeners.delete(listener)
      }
    }

    return {
      transport,
      request,
      notify,
      sendResponse,
      registerRequestHandler,
      setFallbackRequestHandler,
      notifications: Stream.fromPubSub(notificationPubSub),
      subscribeNotifications: PubSub.subscribe(notificationPubSub),
      addNotificationListener,
      close
    }
  })
