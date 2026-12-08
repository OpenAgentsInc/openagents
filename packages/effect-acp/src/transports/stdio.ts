/**
 * `AcpStdioTransport`: Newline-delimited JSON-RPC 2.0 over child process stdin/stdout.
 *
 * Implements:
 *   - Strict UTF-8 chunked line framing with configurable `maxLineBytes` guard
 *   - Blank-line skipping & batch rejection hygiene
 *   - Bounded stderr ring capture included in unexpected-exit diagnostics
 *   - Graceful shutdown (`stdin.end()` -> `SIGTERM` -> `SIGKILL` escalation)
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process"

import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Queue from "effect/Queue"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { AcpTransportError } from "../errors.ts"
import {
  makeBatchRejectedErrorResponse,
  parseJsonRpcText,
  type AcpTransport,
  type JsonRpcMessage
} from "../rpc.ts"

export const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024 // 16 MiB
export const DEFAULT_MAX_STDERR_BYTES = 64 * 1024 // 64 KiB
export const DEFAULT_GRACEFUL_SHUTDOWN_MS = 500

export interface AcpStdioTransportOptions {
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly exactEnv?: boolean | undefined
  readonly uid?: number | undefined
  readonly gid?: number | undefined
  readonly maxLineBytes?: number | undefined
  readonly maxStderrBytes?: number | undefined
  readonly gracefulShutdownMs?: number | undefined
  readonly ignoreNonJsonLines?: boolean | undefined
  readonly onNonJsonStdout?: ((line: string) => void) | undefined
  readonly onStderr?: ((chunk: string) => void) | undefined
}

export interface AcpStdioTransport extends AcpTransport {
  readonly kind: "stdio"
  readonly pid: number | undefined
  readonly getStderr: () => string
}

const createStderrRing = (maxBytes: number) => {
  let chunks: Array<Buffer> = []
  let totalBytes = 0

  return {
    push: (chunk: Buffer): void => {
      if (maxBytes <= 0 || chunk.byteLength === 0) return
      if (chunk.byteLength >= maxBytes) {
        chunks = [chunk.subarray(chunk.byteLength - maxBytes)]
        totalBytes = maxBytes
        return
      }
      chunks.push(chunk)
      totalBytes += chunk.byteLength
      while (totalBytes > maxBytes && chunks.length > 0) {
        const overflow = totalBytes - maxBytes
        const head = chunks[0]!
        if (head.byteLength <= overflow) {
          chunks.shift()
          totalBytes -= head.byteLength
        } else {
          chunks[0] = head.subarray(overflow)
          totalBytes -= overflow
        }
      }
    },
    read: (): string => (chunks.length === 0 ? "" : Buffer.concat(chunks).toString("utf8"))
  }
}

const waitForChildEvent = (
  child: ChildProcessWithoutNullStreams,
  event: "close" | "exit"
): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    const onEvent = () => resume(Effect.void)
    child.once(event, onEvent)
    return Effect.sync(() => {
      child.removeListener(event, onEvent)
    })
  })

const terminateChildGracefullyEffect = (
  child: ChildProcessWithoutNullStreams,
  gracefulShutdownMs: number
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (child.exitCode !== null || child.signalCode !== null) return
    const closeFiber = yield* Effect.forkChild(waitForChildEvent(child, "close"))
    const exitFiber = yield* Effect.forkChild(waitForChildEvent(child, "exit"))
    yield* Effect.sync(() => {
      try {
        child.stdin.end()
      } catch {
        // ignore
      }
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
    })
    const graceOutcome = yield* Effect.raceFirst(
      Fiber.await(closeFiber).pipe(Effect.as("closed" as const)),
      Effect.raceFirst(
        Fiber.await(exitFiber).pipe(Effect.as("exited" as const)),
        Effect.sleep(Duration.millis(Math.max(20, gracefulShutdownMs))).pipe(
          Effect.as("timeout" as const)
        )
      )
    )
    if (graceOutcome === "closed") {
      yield* Fiber.interrupt(exitFiber)
      return
    }
    if (graceOutcome === "exited") {
      yield* Fiber.await(closeFiber).pipe(Effect.timeoutOption(Duration.millis(150)))
      yield* Fiber.interrupt(closeFiber)
      return
    }
    if (child.exitCode === null && child.signalCode === null) {
      yield* Effect.sync(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
      })
    }
    yield* Fiber.await(closeFiber).pipe(Effect.timeoutOption(Duration.millis(250)))
    yield* Fiber.interrupt(closeFiber)
    yield* Fiber.interrupt(exitFiber)
  })

export const makeAcpStdioTransport = (
  options: AcpStdioTransportOptions
): Effect.Effect<AcpStdioTransport, AcpTransportError, Scope.Scope> =>
  Effect.gen(function* () {
    const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES
    const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES
    const gracefulShutdownMs = options.gracefulShutdownMs ?? DEFAULT_GRACEFUL_SHUTDOWN_MS
    const stderrRing = createStderrRing(maxStderrBytes)
    const incomingQueue = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>()
    let runtimeDisposed = false
    const transportRuntime = yield* Effect.acquireRelease(
      Effect.sync(() => ManagedRuntime.make(Layer.empty)),
      (rt) =>
        Effect.suspend(() => {
          runtimeDisposed = true
          return Effect.promise(() => rt.dispose().catch(() => undefined))
        })
    )

    const child = yield* Effect.tryPromise({
      try: async () => {
        const { spawn } = await import("node:child_process")
        return spawn(options.command, [...(options.args ?? [])], {
          cwd: options.cwd,
          env: options.env
            ? options.exactEnv
              ? (options.env as NodeJS.ProcessEnv)
              : { ...process.env, ...options.env }
            : process.env,
          ...(options.uid !== undefined ? { uid: options.uid } : {}),
          ...(options.gid !== undefined ? { gid: options.gid } : {}),
          stdio: ["pipe", "pipe", "pipe"]
        })
      },
      catch: (cause) =>
        new AcpTransportError({
          transport: "stdio",
          operation: "spawn",
          detail: `Failed to spawn ACP command '${options.command}'`,
          cause
        })
    })

    let closed = false
    let queueTerminated = false
    let lineBuffer: Buffer = Buffer.alloc(0)
    let lastExitError: AcpTransportError | undefined
    let closeWaiters: Array<() => void> = []

    const buildExitError = (
      code: number | null,
      signal: NodeJS.Signals | string | null
    ): AcpTransportError =>
      new AcpTransportError({
        transport: "stdio",
        operation: "exit",
        detail:
          code === 0 && signal === null
            ? "ACP child process exited"
            : "ACP child process exited unexpectedly",
        exitCode: code,
        signal,
        stderr: stderrRing.read()
      })

    const getExitError = (): AcpTransportError | undefined => {
      if (closed) return undefined
      if (lastExitError) {
        const latestStderr = stderrRing.read()
        return latestStderr !== (lastExitError.stderr ?? "")
          ? new AcpTransportError({
              transport: "stdio",
              operation: "exit",
              detail: lastExitError.detail,
              exitCode: lastExitError.exitCode,
              signal: lastExitError.signal,
              stderr: latestStderr,
              cause: lastExitError.cause
            })
          : lastExitError
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        lastExitError = buildExitError(child.exitCode, child.signalCode)
        return lastExitError
      }
      return undefined
    }

    const awaitExitError = (
      graceMs = 250
    ): Effect.Effect<AcpTransportError | undefined> =>
      Effect.suspend(() => {
        const immediate = getExitError()
        if (immediate) return Effect.succeed(immediate)
        if (closed) return Effect.succeed(undefined)
        return Effect.callback<void>((resume) => {
          let settled = false
          const finish = () => {
            if (settled) return
            settled = true
            closeWaiters = closeWaiters.filter((w) => w !== finish)
            resume(Effect.void)
          }
          closeWaiters.push(finish)
          return Effect.sync(() => {
            settled = true
            closeWaiters = closeWaiters.filter((w) => w !== finish)
          })
        }).pipe(
          Effect.timeoutOption(Duration.millis(Math.max(1, graceMs))),
          Effect.map(() => getExitError())
        )
      })

    child.stdin.on("error", () => {
      // Prevent unhandled EPIPE socket errors when child exits while writing;
      // write callbacks and close/exit handlers surface the real child exit.
    })

    const failQueue = (error: AcpTransportError): void => {
      if (queueTerminated) return
      queueTerminated = true
      if (!runtimeDisposed) {
        transportRuntime.runSync(Queue.failCause(incomingQueue, Cause.fail(error)))
      }
    }

    const endQueue = (): void => {
      if (queueTerminated) return
      queueTerminated = true
      if (!runtimeDisposed) {
        transportRuntime.runSync(Queue.end(incomingQueue))
      }
    }

    const processLineBytes = (rawBytes: Buffer): void => {
      if (rawBytes.byteLength > maxLineBytes) {
        failQueue(
          new AcpTransportError({
            transport: "stdio",
            operation: "read",
            detail: `Incoming ACP stdio line exceeded MAX_LINE_BYTES (${rawBytes.byteLength} > ${maxLineBytes})`,
            stderr: stderrRing.read()
          })
        )
        if (!runtimeDisposed) {
          transportRuntime.runFork(terminateChildGracefullyEffect(child, gracefulShutdownMs))
        }
        return
      }

      const line = rawBytes.toString("utf8").replace(/\r$/, "")
      const trimmed = line.trim()
      if (trimmed.length === 0) return

      if (
        options.ignoreNonJsonLines === true &&
        trimmed[0] !== "{" &&
        trimmed[0] !== "["
      ) {
        options.onNonJsonStdout?.(line)
        return
      }

      const parsed = parseJsonRpcText(line)
      if (
        options.ignoreNonJsonLines === true &&
        trimmed[0] === "[" &&
        parsed.kind === "parse_error"
      ) {
        options.onNonJsonStdout?.(line)
        return
      }
      if (parsed.kind === "message") {
        if (!runtimeDisposed) {
          transportRuntime.runSync(Queue.offer(incomingQueue, parsed.message))
        }
        return
      }

      if (parsed.kind === "batch") {
        // ACP forbids JSON-RPC batches: emit a single -32600 error with id: null if writable,
        // and fail stream since an agent sending batches violates ACP-TRANSPORT-001.
        if (!closed && !child.stdin.destroyed && child.stdin.writable) {
          try {
            child.stdin.write(`${JSON.stringify(makeBatchRejectedErrorResponse())}\n`)
          } catch {
            // ignore
          }
        }
        failQueue(
          new AcpTransportError({
            transport: "stdio",
            operation: "read",
            detail: "Received disallowed JSON-RPC batch array on ACP stdio stream",
            stderr: stderrRing.read()
          })
        )
        return
      }

      failQueue(
        new AcpTransportError({
          transport: "stdio",
          operation: "read",
          detail: `Malformed JSON-RPC frame on ACP stdio stream: ${parsed.reason}`,
          stderr: stderrRing.read(),
          cause: parsed.kind === "parse_error" ? parsed.cause : undefined
        })
      )
    }

    child.stderr.on("data", (chunk: Buffer) => {
      stderrRing.push(chunk)
      if (options.onStderr) {
        try {
          options.onStderr(chunk.toString("utf8"))
        } catch {
          // ignore
        }
      }
    })

    child.stdout.on("data", (chunk: Buffer) => {
      if (queueTerminated) return
      let offset = 0
      while (offset < chunk.byteLength) {
        const nlIdx = chunk.indexOf(0x0a, offset)
        if (nlIdx === -1) {
          const tail = chunk.subarray(offset)
          if (lineBuffer.byteLength + tail.byteLength > maxLineBytes) {
            failQueue(
              new AcpTransportError({
                transport: "stdio",
                operation: "read",
                detail: `Incoming ACP stdio line exceeded MAX_LINE_BYTES (${lineBuffer.byteLength + tail.byteLength} > ${maxLineBytes})`,
                stderr: stderrRing.read()
              })
            )
            lineBuffer = Buffer.alloc(0)
            if (!runtimeDisposed) {
              transportRuntime.runFork(terminateChildGracefullyEffect(child, gracefulShutdownMs))
            }
            return
          }
          lineBuffer = lineBuffer.byteLength === 0 ? Buffer.from(tail) : Buffer.concat([lineBuffer, tail])
          return
        }

        const segment = chunk.subarray(offset, nlIdx)
        const fullLine =
          lineBuffer.byteLength === 0 ? segment : Buffer.concat([lineBuffer, segment])
        lineBuffer = Buffer.alloc(0)
        processLineBytes(fullLine)
        if (queueTerminated) return
        offset = nlIdx + 1
      }
    })

    child.stdout.on("end", () => {
      if (!queueTerminated && lineBuffer.byteLength > 0) {
        const remaining = lineBuffer
        lineBuffer = Buffer.alloc(0)
        processLineBytes(remaining)
      }
    })

    child.on("error", (err) => {
      failQueue(
        new AcpTransportError({
          transport: "stdio",
          operation: "process",
          detail: `ACP child process error: ${err.message}`,
          stderr: stderrRing.read(),
          cause: err
        })
      )
    })

    child.on("close", (code, signal) => {
      if (!closed) {
        lastExitError = buildExitError(code, signal)
      }
      const waiters = closeWaiters.splice(0)
      for (const waiter of waiters) {
        waiter()
      }
      if (closed) {
        endQueue()
        return
      }
      if (code === 0 && signal === null) {
        endQueue()
        return
      }
      failQueue(lastExitError!)
    })

    const close: Effect.Effect<void> = Effect.suspend(() => {
      if (closed) return Effect.void
      closed = true
      const waiters = closeWaiters.splice(0)
      for (const waiter of waiters) {
        waiter()
      }
      return terminateChildGracefullyEffect(child, gracefulShutdownMs).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            if (queueTerminated) return Effect.void
            queueTerminated = true
            return Queue.end(incomingQueue).pipe(Effect.asVoid)
          })
        )
      )
    })

    yield* Effect.addFinalizer(() => close)

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.suspend(() => {
        if (closed) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Cannot write to closed ACP child stdin",
              stderr: stderrRing.read()
            })
          )
        }
        if (child.stdin.destroyed || !child.stdin.writable) {
          return awaitExitError(250).pipe(
            Effect.flatMap((exitErr) =>
              Effect.fail(
                exitErr ??
                  new AcpTransportError({
                    transport: "stdio",
                    operation: "send",
                    detail: "Cannot write to closed ACP child stdin",
                    stderr: stderrRing.read()
                  })
              )
            )
          )
        }
        let encoded: string
        try {
          encoded = JSON.stringify(message)
        } catch (cause) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "encode",
              detail: "Failed to serialize JSON-RPC message",
              cause
            })
          )
        }
        const byteLen = Buffer.byteLength(encoded, "utf8") + 1
        if (byteLen > maxLineBytes) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: `Outgoing ACP stdio message exceeded MAX_LINE_BYTES (${byteLen} > ${maxLineBytes})`
            })
          )
        }
        return Effect.callback<void, Error>((resume) => {
          child.stdin.write(`${encoded}\n`, "utf8", (err) => {
            if (err) {
              resume(Effect.fail(err))
            } else {
              resume(Effect.void)
            }
          })
        }).pipe(
          Effect.catch((err) =>
            awaitExitError(250).pipe(
              Effect.flatMap((exitErr) =>
                Effect.fail(
                  exitErr ??
                    new AcpTransportError({
                      transport: "stdio",
                      operation: "send",
                      detail: `Failed to write to ACP child stdin: ${err.message}`,
                      stderr: stderrRing.read(),
                      cause: err
                    })
                )
              )
            )
          )
        )
      })

    return {
      kind: "stdio",
      pid: child.pid,
      send,
      incoming: Stream.fromQueue(incomingQueue),
      close,
      getStderr: () => stderrRing.read(),
      getExitError,
      awaitExitError
    }
  })
