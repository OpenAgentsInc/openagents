/**
 * Node stdio newline-delimited JSON-RPC 2.0 `AcpTransport` for `psionic-code acp`.
 */
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Queue from "effect/Queue"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import {
  AcpTransportError,
  makeBatchRejectedErrorResponse,
  parseJsonRpcText,
  type AcpTransport,
  type JsonRpcMessage
} from "@openagentsinc/effect-acp"
import { ndjsonSafeStringify } from "./streamJsonProtocol.ts"

export const DEFAULT_MAX_ACP_LINE_BYTES = 16 * 1024 * 1024 // 16 MiB

export interface NodeStdioServerAcpTransportOptions {
  readonly input?: NodeJS.ReadableStream | undefined
  readonly output?: Pick<NodeJS.WritableStream, "write"> | undefined
  readonly writeLine?: ((line: string) => void) | undefined
  readonly maxLineBytes?: number | undefined
  readonly onInputClosed?: (() => void) | undefined
}

export const makeNodeStdioServerAcpTransport = (
  options: NodeStdioServerAcpTransportOptions = {}
): Effect.Effect<AcpTransport, never, Scope.Scope> =>
  Effect.gen(function* () {
    const input = options.input ?? process.stdin
    const output = options.output ?? process.stdout
    const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_ACP_LINE_BYTES
    const incomingQueue = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>()

    let runtimeDisposed = false
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() => ManagedRuntime.make(Layer.empty)),
      (rt) =>
        Effect.suspend(() => {
          runtimeDisposed = true
          return Effect.promise(() => rt.dispose().catch(() => undefined))
        })
    )

    let closed = false
    let queueTerminated = false
    let lineBuffer: Buffer = Buffer.alloc(0)

    const endQueue = (): void => {
      if (queueTerminated) return
      queueTerminated = true
      if (!runtimeDisposed) {
        runtime.runSync(Queue.end(incomingQueue))
      }
    }

    const failQueue = (error: AcpTransportError): void => {
      if (queueTerminated) return
      queueTerminated = true
      if (!runtimeDisposed) {
        runtime.runSync(Queue.failCause(incomingQueue, Cause.fail(error)))
      }
    }

    const writeRawLine = (line: string): void => {
      if (options.writeLine) {
        options.writeLine(line)
      } else {
        output.write(line)
      }
    }

    const processLineBytes = (rawBytes: Buffer): void => {
      if (rawBytes.byteLength > maxLineBytes) {
        writeRawLine(
          `${ndjsonSafeStringify({
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: `Incoming ACP stdio line exceeded maxLineBytes (${rawBytes.byteLength} > ${maxLineBytes})`
            }
          })}\n`
        )
        return
      }
      const line = rawBytes.toString("utf8").replace(/\r$/, "").trim()
      if (line.length === 0) return

      const parsed = parseJsonRpcText(line)
      if (parsed.kind === "message") {
        if (!runtimeDisposed) {
          runtime.runSync(Queue.offer(incomingQueue, parsed.message))
        }
        return
      }
      if (parsed.kind === "batch") {
        writeRawLine(`${ndjsonSafeStringify(makeBatchRejectedErrorResponse())}\n`)
        return
      }
      writeRawLine(
        `${ndjsonSafeStringify({
          jsonrpc: "2.0",
          id: null,
          error: {
            code: parsed.kind === "parse_error" ? -32700 : -32600,
            message: parsed.reason
          }
        })}\n`
      )
    }

    const onData = (chunk: Buffer | string): void => {
      if (queueTerminated || closed) return
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk
      let offset = 0
      while (offset < buf.byteLength) {
        const nlIdx = buf.indexOf(0x0a, offset)
        if (nlIdx === -1) {
          const tail = buf.subarray(offset)
          if (lineBuffer.byteLength + tail.byteLength > maxLineBytes) {
            lineBuffer = Buffer.alloc(0)
            writeRawLine(
              `${ndjsonSafeStringify({
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: "Incoming ACP stdio line exceeded maxLineBytes" }
              })}\n`
            )
            return
          }
          lineBuffer =
            lineBuffer.byteLength === 0 ? Buffer.from(tail) : Buffer.concat([lineBuffer, tail])
          return
        }
        const segment = buf.subarray(offset, nlIdx)
        const fullLine =
          lineBuffer.byteLength === 0 ? segment : Buffer.concat([lineBuffer, segment])
        lineBuffer = Buffer.alloc(0)
        processLineBytes(fullLine)
        if (queueTerminated) return
        offset = nlIdx + 1
      }
    }

    const onEnd = (): void => {
      if (!queueTerminated && lineBuffer.byteLength > 0) {
        const remaining = lineBuffer
        lineBuffer = Buffer.alloc(0)
        processLineBytes(remaining)
      }
      endQueue()
      options.onInputClosed?.()
    }

    const onError = (err: Error): void => {
      failQueue(
        new AcpTransportError({
          transport: "stdio",
          operation: "read",
          detail: `ACP server stdin error: ${err.message}`,
          cause: err
        })
      )
      options.onInputClosed?.()
    }

    input.on("data", onData)
    input.once("end", onEnd)
    input.once("close", onEnd)
    input.once("error", onError)
    ;(input as Partial<NodeJS.ReadStream>).resume?.()

    const close: Effect.Effect<void> = Effect.sync(() => {
      if (closed) return
      closed = true
      input.removeListener("data", onData)
      input.removeListener("end", onEnd)
      input.removeListener("close", onEnd)
      input.removeListener("error", onError)
      endQueue()
    })

    yield* Effect.addFinalizer(() => close)

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.suspend(() => {
        if (closed) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Cannot send ACP message on closed stdio server transport"
            })
          )
        }
        let encoded: string
        try {
          encoded = ndjsonSafeStringify(message)
        } catch (cause) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "encode",
              detail: "Failed to serialize ACP JSON-RPC message",
              cause
            })
          )
        }
        try {
          writeRawLine(`${encoded}\n`)
          return Effect.void
        } catch (cause) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Failed to write ACP JSON-RPC message to stdout",
              cause
            })
          )
        }
      })

    return {
      kind: "stdio",
      send,
      incoming: Stream.fromQueue(incomingQueue),
      close
    }
  })
