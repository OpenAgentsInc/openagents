// Firm reason: 6 (Structured rotating desktop logger + Effect Logger layer modeled on OpenCode packages/desktop/src/main/native/logging.ts #14507 #14511).
import { Cause, Config, ConfigProvider, Context, Effect, Layer, Logger, Option } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type DesktopLogLevel = "info" | "warn" | "error"

export interface DesktopLogEntry {
  readonly at: string
  readonly level: DesktopLogLevel
  readonly scope: string
  readonly message: string
}

const MAX_MEMORY_ENTRIES = 200
const MAX_LOG_FILE_BYTES = 2 * 1024 * 1024

function defaultLogFilePath(): string {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim() ?? ""
  const base = xdg.length > 0 ? path.join(xdg, "openagents") : path.join(os.homedir(), ".config", "openagents")
  return path.join(base, "logs", "desktop.log")
}

export class DesktopLogger {
  private readonly filePath: string
  private readonly entries: Array<DesktopLogEntry> = []

  constructor(filePath: string = defaultLogFilePath()) {
    this.filePath = filePath
  }

  getLogFilePath(): string {
    return this.filePath
  }

  getRecentEntries(): ReadonlyArray<DesktopLogEntry> {
    return [...this.entries]
  }

  log(level: DesktopLogLevel, scope: string, message: string): void {
    const entry: DesktopLogEntry = {
      at: new Date().toISOString(),
      level,
      scope,
      message: message.replace(/\r?\n/g, " ").slice(0, 600)
    }
    this.entries.push(entry)
    if (this.entries.length > MAX_MEMORY_ENTRIES) {
      this.entries.shift()
    }
    if (this.filePath === ":memory:") return
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      try {
        const stat = fs.statSync(this.filePath)
        if (stat.size >= MAX_LOG_FILE_BYTES) {
          const rotated = `${this.filePath}.1`
          try {
            fs.unlinkSync(rotated)
          } catch {
            // ignore missing old rotation
          }
          fs.renameSync(this.filePath, rotated)
        }
      } catch {
        // file does not exist yet
      }
      fs.appendFileSync(
        this.filePath,
        `${entry.at} [${entry.level.toUpperCase()}] [${entry.scope}] ${entry.message}\n`,
        "utf8"
      )
    } catch {
      // ignore disk write errors during shutdown
    }
  }

  info(scope: string, message: string): void {
    this.log("info", scope, message)
  }

  warn(scope: string, message: string): void {
    this.log("warn", scope, message)
  }

  error(scope: string, message: string): void {
    this.log("error", scope, message)
  }
}

let sharedLogger: DesktopLogger | null = null

export function getDesktopLogger(): DesktopLogger {
  if (!sharedLogger) {
    sharedLogger = new DesktopLogger()
  }
  return sharedLogger
}

const BROKEN_STDIO_PIPE_CODES = new Set([
  "EPIPE",
  "ERR_STREAM_DESTROYED",
  "EOF",
  "EINVAL",
  "EBADF"
])

export function isBrokenStdioPipeError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false
  const code = (err as { readonly code?: unknown }).code
  return typeof code === "string" && BROKEN_STDIO_PIPE_CODES.has(code)
}

const guardedStdioStreams = new WeakSet<object>()

export interface GuardableWritableStream {
  on(event: string, listener: (err: unknown) => void): unknown
  // Method syntax preserves compatibility with Node's overloaded `WriteStream.write` signatures.
  write(chunk: string | Uint8Array, encodingOrCb?: unknown, cb?: unknown): boolean
}

function invokeOptionalWriteCallback(args: ReadonlyArray<unknown>): void {
  const maybeCb = args.length >= 2 ? args[args.length - 1] : undefined
  if (typeof maybeCb === "function") {
    try {
      ;(maybeCb as (err?: Error | null) => void)(null)
    } catch (err: unknown) {
      recordNonFatalError("desktop/stdio", err, "dead-pipe-callback")
    }
  }
}

/**
 * Guards `process.stdout` and `process.stderr` against `EPIPE` / closed-pipe crashes on
 * detached GUI launches (most notably Windows NSIS "Run OpenAgents" launching Electron
 * with an inherited pipe whose read end closes immediately when the installer exits).
 */
export function installBrokenStdioPipeGuard(
  streams: ReadonlyArray<GuardableWritableStream | null | undefined> = [
    process.stdout,
    process.stderr
  ]
): void {
  for (const stream of streams) {
    if (!stream || guardedStdioStreams.has(stream)) continue
    guardedStdioStreams.add(stream)

    let broken = false
    const originalWrite = stream.write.bind(stream)

    stream.on("error", (err: unknown) => {
      if (isBrokenStdioPipeError(err)) {
        broken = true
        return
      }
      getDesktopLogger().warn(
        "stdio",
        `Unhandled stdio stream error: ${err instanceof Error ? err.message : String(err)}`
      )
    })

    stream.write = (chunk: string | Uint8Array, encodingOrCb?: unknown, cb?: unknown): boolean => {
      const args: Array<unknown> =
        cb !== undefined
          ? [chunk, encodingOrCb, cb]
          : encodingOrCb !== undefined
            ? [chunk, encodingOrCb]
            : [chunk]
      if (broken) {
        invokeOptionalWriteCallback(args)
        return false
      }
      try {
        if (cb !== undefined) return originalWrite(chunk, encodingOrCb, cb)
        if (encodingOrCb !== undefined) return originalWrite(chunk, encodingOrCb)
        return originalWrite(chunk)
      } catch (err: unknown) {
        if (isBrokenStdioPipeError(err)) {
          broken = true
          invokeOptionalWriteCallback(args)
          return false
        }
        throw err
      }
    }
  }
}

export class DesktopLoggerService extends Context.Service<
  DesktopLoggerService,
  DesktopLogger
>()("@openagentsinc/desktop/DesktopLoggerService") {}

function mapEffectLogLevel(level: string): DesktopLogLevel {
  const normalized = level.toLowerCase()
  if (normalized === "error" || normalized === "fatal") return "error"
  if (normalized === "warning" || normalized === "warn") return "warn"
  return "info"
}

function formatEffectLogMessage(message: unknown, cause: Cause.Cause<unknown>): string {
  const parts: Array<string> = []
  if (Array.isArray(message)) {
    for (const item of message) {
      parts.push(typeof item === "string" ? item : JSON.stringify(item))
    }
  } else if (message !== undefined) {
    parts.push(typeof message === "string" ? message : JSON.stringify(message))
  }
  if (cause.reasons.length > 0) {
    parts.push(Cause.pretty(cause))
  }
  return parts.join(" ")
}

/**
 * Effect `Logger` adapter writing Effect structured logs into `DesktopLogger`'s
 * rotating log file and in-memory diagnostic ring buffer (#14507).
 */
export function makeDesktopEffectLogger(
  desktopLogger: DesktopLogger
): Logger.Logger<unknown, void> {
  return Logger.make((options) => {
    const level = mapEffectLogLevel(String(options.logLevel))
    const msg = formatEffectLogMessage(options.message, options.cause)
    desktopLogger.log(level, "effect", msg)
  })
}

/**
 * Provides `DesktopLoggerService` and installs the Effect `Logger` layer backed
 * by the same `DesktopLogger` instance (#14507).
 */
const DesktopLogEnvConfig = Config.all({
  xdgConfigHome: Config.option(Config.String("XDG_CONFIG_HOME"))
})

/**
 * Resolves the desktop rotating log file path using Effect `Config` (#14511).
 */
export const resolveDesktopLogFilePathEffect = Effect.fn("DesktopLogger.resolveLogFilePath")(
  function*(env: Record<string, string | undefined> = process.env) {
    const parsed = yield* DesktopLogEnvConfig.parse(ConfigProvider.fromEnv(env)).pipe(
      Effect.catch(() => Effect.succeed({ xdgConfigHome: Option.none<string>() }))
    )
    const xdg = Option.getOrElse(parsed.xdgConfigHome, () => "").trim()
    const base =
      xdg.length > 0 ? path.join(xdg, "openagents") : path.join(os.homedir(), ".config", "openagents")
    return path.join(base, "logs", "desktop.log")
  }
)

export function makeDesktopLoggerLayer(
  loggerOrFilePath?: DesktopLogger | string
): Layer.Layer<DesktopLoggerService> {
  const desktopLogger =
    loggerOrFilePath instanceof DesktopLogger
      ? loggerOrFilePath
      : new DesktopLogger(loggerOrFilePath)
  return Layer.mergeAll(
    Layer.succeed(DesktopLoggerService, desktopLogger),
    Logger.layer([makeDesktopEffectLogger(desktopLogger)])
  )
}
