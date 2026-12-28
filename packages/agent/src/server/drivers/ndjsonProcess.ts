/**
 * Pure Effect v4 NDJSON child-process framing & executable resolution helpers
 * for native-resume external harness `PsionicSessionDriver` adapters (`#15038`).
 *
 * Zero `Effect.run*`, zero `ManagedRuntime.make`, zero `new Promise`.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"

const MAX_STDERR_CHARS = 16_384
const MAX_LINE_BYTES = 16 * 1024 * 1024

export class NdjsonProcessError extends Data.TaggedError("NdjsonProcessError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export function isDriverBinaryResolvable(
  command: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  if (path.isAbsolute(trimmed) || trimmed.includes(path.sep)) {
    try {
      fs.accessSync(trimmed, fs.constants.X_OK)
      return true
    } catch {
      return process.platform === "win32" && fs.existsSync(trimmed)
    }
  }
  const pathVar = env["PATH"] ?? ""
  const exts =
    process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""]
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const full = path.join(dir, `${trimmed}${ext}`)
      try {
        fs.accessSync(full, fs.constants.X_OK)
        return true
      } catch {
        // Continue searching PATH
      }
    }
  }
  return false
}

export interface SpawnNdjsonProcessOptions {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export interface NdjsonProcessHandle {
  readonly pid: number | undefined
  readonly frames: Stream.Stream<Record<string, unknown>, NdjsonProcessError>
  readonly writeJson: (payload: Record<string, unknown>) => Effect.Effect<void, NdjsonProcessError>
  readonly getStderr: () => string
  readonly isExited: () => boolean
  readonly terminate: Effect.Effect<void>
}

export const spawnNdjsonProcessEffect = (
  options: SpawnNdjsonProcessOptions
): Effect.Effect<NdjsonProcessHandle, NdjsonProcessError> =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Record<string, unknown>, NdjsonProcessError | Cause.Done>()
    let stderrBuf = ""
    let ended = false
    let exited = false

    const child = yield* Effect.try({
      try: () =>
        spawn(options.command, [...options.args], {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          stdio: ["pipe", "pipe", "pipe"]
        }) as ChildProcessWithoutNullStreams,
      catch: (err) =>
        new NdjsonProcessError({
          message: `Failed to spawn '${options.command}': ${err instanceof Error ? err.message : String(err)}`,
          cause: err
        })
    })

    const finishOk = (): void => {
      if (ended) return
      ended = true
      Queue.endUnsafe(queue)
    }

    const finishErr = (err: NdjsonProcessError): void => {
      if (ended) return
      ended = true
      Queue.failCauseUnsafe(queue, Cause.fail(err))
    }

    child.stdin.on("error", () => undefined)
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuf = (stderrBuf + chunk.toString("utf8")).slice(-MAX_STDERR_CHARS)
    })

    let partial: Buffer = Buffer.alloc(0)
    const emitLine = (lineBuf: Buffer): void => {
      const trimmed = lineBuf.toString("utf8").trim()
      if (!trimmed || trimmed[0] !== "{") return
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          Queue.offerUnsafe(queue, parsed as Record<string, unknown>)
        }
      } catch {
        // Skip non-JSON diagnostic lines
      }
    }

    child.stdout.on("data", (chunk: Buffer) => {
      if (ended) return
      const combined = partial.byteLength > 0 ? Buffer.concat([partial, chunk]) : chunk
      if (combined.byteLength > MAX_LINE_BYTES) {
        finishErr(new NdjsonProcessError({ message: `NDJSON stdout frame exceeded ${MAX_LINE_BYTES} bytes` }))
        try {
          child.kill("SIGTERM")
        } catch {
          // ignore
        }
        return
      }
      let offset = 0
      while (offset < combined.byteLength) {
        const nl = combined.indexOf(0x0a, offset)
        if (nl === -1) break
        emitLine(combined.subarray(offset, nl))
        offset = nl + 1
      }
      partial = combined.subarray(offset)
    })

    child.on("error", (err) => {
      exited = true
      finishErr(
        err instanceof NdjsonProcessError
          ? err
          : new NdjsonProcessError({
              message: err instanceof Error ? err.message : String(err),
              cause: err
            })
      )
    })

    child.on("close", (code, signal) => {
      exited = true
      if (partial.byteLength > 0) {
        emitLine(partial)
        partial = Buffer.alloc(0)
      }
      if (code !== 0 && code !== null) {
        const detail = stderrBuf.trim()
        finishErr(
          new NdjsonProcessError({
            message: `External CLI '${options.command}' exited with code ${code}${detail ? `: ${detail}` : ""}`
          })
        )
      } else if (signal && !ended) {
        finishOk()
      } else {
        finishOk()
      }
    })

    const writeJson = (payload: Record<string, unknown>): Effect.Effect<void, NdjsonProcessError> =>
      Effect.callback<void, NdjsonProcessError>((resume) => {
        if (exited || child.stdin.destroyed) {
          resume(
            Effect.fail(
              new NdjsonProcessError({
                message: `Cannot write to closed '${options.command}' stdin`
              })
            )
          )
          return
        }
        const encoded = `${JSON.stringify(payload)}\n`
        child.stdin.write(encoded, "utf8", (err) => {
          if (err) {
            resume(
              Effect.fail(
                new NdjsonProcessError({
                  message: err.message,
                  cause: err
                })
              )
            )
          } else {
            resume(Effect.void)
          }
        })
      })

    const terminate: Effect.Effect<void> = Effect.gen(function* () {
      if (exited && child.exitCode !== null) {
        finishOk()
        return
      }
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
      const exitedGracefully = yield* Effect.callback<boolean>((resume) => {
        if (exited || child.exitCode !== null || child.signalCode !== null) {
          resume(Effect.succeed(true))
          return
        }
        const onExit = () => resume(Effect.succeed(true))
        child.once("close", onExit)
        return Effect.sync(() => {
          child.removeListener("close", onExit)
        })
      }).pipe(
        Effect.timeoutOption(Duration.millis(400)),
        Effect.map((opt) => opt._tag === "Some")
      )
      if (!exitedGracefully) {
        yield* Effect.sync(() => {
          try {
            child.kill("SIGKILL")
          } catch {
            // ignore
          }
        })
      }
      finishOk()
    })

    return {
      pid: child.pid,
      frames: Stream.fromQueue(queue),
      writeJson,
      getStderr: () => stderrBuf,
      isExited: () => exited,
      terminate
    }
  })

export const awaitAbortSignalEffect = (signal: AbortSignal): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (signal.aborted) {
      resume(Effect.void)
      return
    }
    const onAbort = () => resume(Effect.void)
    signal.addEventListener("abort", onAbort, { once: true })
    return Effect.sync(() => {
      signal.removeEventListener("abort", onAbort)
    })
  })
