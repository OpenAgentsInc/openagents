// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Shared Loopback HTTP Sidecar Process Supervisor (`#14325`, Effect v4 refactor `#14499`).
 *
 * Unifies localhost free-port probing, `/health` polling with Effect timeouts,
 * single-flight boot deduplication, `proc.once("error")` + early-exit log-tail diagnostics,
 * PID/port runfile lifecycle, and `SIGTERM -> SIGKILL` graceful teardown across
 * `PsionicProcessSupervisor` (`psionic-inkling-serve`), `ErgoLocalSupervisor`
 * (`psionic-ergo-metal`), `Qwen4LocalSupervisor` (`psionic-qwen4-serve`), and
 * `TranscribeLocalSupervisor` (`cohere-transcribe`).
 */
import { execFile as nodeExecFile, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import net from "node:net"
import path from "node:path"
import { promisify } from "node:util"
import { Context, Deferred, Duration, Effect, Layer, ManagedRuntime, Option, Ref, type Scope } from "effect"
import {
  SidecarEarlyExitError,
  SidecarHealthTimeoutError,
  SidecarPortUnavailableError,
  SidecarSpawnError
} from "./sidecarErrors.ts"

export {
  SidecarEarlyExitError,
  SidecarHealthTimeoutError,
  SidecarPortUnavailableError,
  SidecarSpawnError
}

export interface FindFreePortOptions {
  readonly preferredPort?: number | null | undefined
  readonly rangeStart?: number | undefined
  readonly rangeEnd?: number | undefined
  readonly allowEphemeralFallback?: boolean | undefined
  readonly label?: string | undefined
}

export interface ProbeSidecarHealthOptions<THealth> {
  readonly timeoutMs?: number | undefined
  readonly fetchFn?: typeof fetch | undefined
  readonly parseHealth: (body: unknown) => THealth | null
}

export interface HttpSidecarSupervisorOptions<THealth> {
  readonly name: string
  readonly parseHealth: (body: unknown) => THealth | null
  readonly fetchFn?: typeof fetch | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly defaultPort?: number | undefined
  readonly portRangeStart?: number | undefined
  readonly portRangeEnd?: number | undefined
  readonly allowEphemeralPortFallback?: boolean | undefined
  readonly healthPollMs?: number | undefined
  readonly bootTimeoutMs?: number | undefined
  readonly stopTimeoutMs?: number | undefined
  readonly pidFilePath?: string | null | undefined
  readonly portFilePath?: string | null | undefined
  /**
   * When true (default), automatically appends `--parent-pid <parentPid>` when spawning
   * sidecar binaries whose `--help` output advertises `--parent-pid`.
   */
  readonly bindToParentProcess?: boolean | undefined
  readonly parentPid?: number | null | undefined
  readonly probeBinaryHelp?: ((binaryPath: string) => Promise<string | undefined>) | undefined
}

export interface HttpSidecarSpawnSpec {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly port: number
  readonly logFilePath: string
  readonly runDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly logTailLines?: number | undefined
  readonly bindToParentProcess?: boolean | undefined
  readonly parentPid?: number | null | undefined
  readonly onSpawned?: ((child: ChildProcess) => void) | undefined
  readonly onLogLine?: ((line: string) => void) | undefined
  readonly onExitAfterReady?:
    | ((code: number | null, signal: NodeJS.Signals | null) => void)
    | undefined
}

export interface HttpSidecarBootResult<THealth> {
  readonly port: number
  readonly pid: number | null
  readonly health: THealth
  readonly child: ChildProcess
}

export function parseValidPort(raw: string | undefined | null): number | null {
  if (!raw) return null
  const n = Number.parseInt(raw.trim(), 10)
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null
  return n
}

const execFileAsync = promisify(nodeExecFile)
const sidecarBinaryHelpCache = new Map<string, string | undefined>()

const RUNTIME_INTERPRETER_BASENAMES = new Set([
  "node",
  "node.exe",
  "bun",
  "bun.exe",
  "deno",
  "deno.exe",
  "sh",
  "bash",
  "zsh",
  "dash",
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
  "python",
  "python3",
  "python.exe"
])

function isRuntimeInterpreterCommand(command: string): boolean {
  if (command === process.execPath) return true
  const base = path.basename(command).toLowerCase()
  return RUNTIME_INTERPRETER_BASENAMES.has(base)
}

export async function probeSidecarBinaryHelpText(
  binaryPath: string
): Promise<string | undefined> {
  if (!binaryPath || isRuntimeInterpreterCommand(binaryPath)) {
    return undefined
  }
  let cacheKey = binaryPath
  try {
    const st = fs.statSync(binaryPath)
    if (!st.isFile()) return undefined
    cacheKey = `${binaryPath}:${st.mtimeMs}:${st.size}`
  } catch {
    if (path.isAbsolute(binaryPath) || binaryPath.includes("/") || binaryPath.includes("\\")) {
      return undefined
    }
  }
  if (sidecarBinaryHelpCache.has(cacheKey)) {
    return sidecarBinaryHelpCache.get(cacheKey)
  }

  let helpText: string | undefined
  try {
    const res = await execFileAsync(binaryPath, ["--help"], {
      timeout: 2_000,
      maxBuffer: 256 * 1024,
      windowsHide: true
    })
    const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim()
    helpText = combined.length > 0 ? combined : undefined
  } catch (err) {
    const e = err as { readonly stdout?: string | Buffer; readonly stderr?: string | Buffer }
    const out = typeof e.stdout === "string" ? e.stdout : (e.stdout?.toString("utf8") ?? "")
    const errOut = typeof e.stderr === "string" ? e.stderr : (e.stderr?.toString("utf8") ?? "")
    const combined = `${out}\n${errOut}`.trim()
    helpText = combined.length > 0 ? combined : undefined
  }
  if (sidecarBinaryHelpCache.size >= 128) {
    const oldest = sidecarBinaryHelpCache.keys().next().value
    if (oldest !== undefined) sidecarBinaryHelpCache.delete(oldest)
  }
  sidecarBinaryHelpCache.set(cacheKey, helpText)
  return helpText
}

export async function sidecarBinarySupportsFlag(
  binaryPath: string,
  flag: string,
  probeHelp: (binaryPath: string) => Promise<string | undefined> = probeSidecarBinaryHelpText
): Promise<boolean> {
  const help = await probeHelp(binaryPath)
  return typeof help === "string" && help.includes(flag)
}

function argsAlreadyIncludeParentPid(args: ReadonlyArray<string>): boolean {
  return args.some((arg) => arg === "--parent-pid" || arg.startsWith("--parent-pid="))
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === "EPERM"
  }
}

/**
 * Checks whether `127.0.0.1:<port>` is free by attempting an ephemeral TCP bind.
 */
export const isPortAvailableEffect = Effect.fn("HttpSidecarSupervisor.isPortAvailable")(
  function* (port: number) {
    return yield* Effect.callback<boolean>((resume) => {
      const server = net.createServer()
      server.unref()
      server.once("error", () => {
        resume(Effect.succeed(false))
      })
      server.listen(port, "127.0.0.1", () => {
        server.close(() => resume(Effect.succeed(true)))
      })
      return Effect.sync(() => {
        server.close()
      })
    })
  }
)

const sidecarSharedRuntime = ManagedRuntime.make(Layer.empty)

export function isPortAvailable(port: number): Promise<boolean> {
  return sidecarSharedRuntime.runPromise(isPortAvailableEffect(port))
}

/**
 * Finds an available loopback port, checking `preferredPort` first, scanning an optional
 * `[rangeStart..rangeEnd]` window, or falling back to an OS-assigned ephemeral port (`0`).
 */
export const findFreeLocalPortEffect = Effect.fn("HttpSidecarSupervisor.findFreeLocalPort")(
  function* (opts: FindFreePortOptions = {}) {
    const label = opts.label ?? "HTTP sidecar"
    const preferred = opts.preferredPort ?? null
    if (
      preferred !== null &&
      preferred >= 1 &&
      preferred <= 65535 &&
      (yield* isPortAvailableEffect(preferred))
    ) {
      return preferred
    }
    if (opts.rangeStart !== undefined && opts.rangeEnd !== undefined) {
      for (let port = opts.rangeStart; port <= opts.rangeEnd; port += 1) {
        if (yield* isPortAvailableEffect(port)) {
          return port
        }
      }
      if (!opts.allowEphemeralFallback) {
        return yield* new SidecarPortUnavailableError({
          sidecarName: label,
          rangeStart: opts.rangeStart,
          rangeEnd: opts.rangeEnd,
          message: `No free localhost port available in range ${opts.rangeStart}..${opts.rangeEnd} for ${label}.`
        })
      }
    }
    return yield* Effect.callback<number, SidecarPortUnavailableError>((resume) => {
      const srv = net.createServer()
      srv.unref()
      srv.once("error", (err) => {
        resume(
          Effect.fail(
            new SidecarPortUnavailableError({
              sidecarName: label,
              message: `Failed to allocate ephemeral loopback port for ${label}: ${err.message}`
            })
          )
        )
      })
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address() as net.AddressInfo
        const port = addr.port
        srv.close(() => resume(Effect.succeed(port)))
      })
      return Effect.sync(() => {
        srv.close()
      })
    })
  }
)

export function findFreeLocalPort(opts: FindFreePortOptions = {}): Promise<number> {
  return sidecarSharedRuntime.runPromise(findFreeLocalPortEffect(opts))
}

/**
 * Reads the last `maxLines` non-empty lines from a sidecar log file.
 */
export const readLogTailEffect = Effect.fn("HttpSidecarSupervisor.readLogTail")(
  function* (logPath: string, maxLines = 5) {
    return yield* Effect.tryPromise({
      try: async () => {
        const content = await fsp.readFile(logPath, "utf8")
        const lines = content
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
        return lines.slice(-maxLines)
      },
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(
      Effect.catch((reason) =>
        Effect.logDebug("HttpSidecarSupervisor.readLogTail skipped unreadable log", {
          logPath,
          reason
        }).pipe(Effect.as<Array<string>>([]))
      )
    )
  }
)

export function readLogTail(logPath: string, maxLines = 5): Promise<Array<string>> {
  return sidecarSharedRuntime.runPromise(readLogTailEffect(logPath, maxLines))
}

export const probeSidecarHealthEffect = Effect.fn("HttpSidecarSupervisor.probeSidecarHealth")(
  function* <THealth>(portOrUrl: number | string, opts: ProbeSidecarHealthOptions<THealth>) {
    const fetchFn = opts.fetchFn ?? fetch
    const timeoutMs = opts.timeoutMs ?? 1500
    const baseUrl =
      typeof portOrUrl === "number"
        ? `http://127.0.0.1:${portOrUrl}`
        : portOrUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")

    const resultOpt = yield* Effect.tryPromise({
      try: async (signal) => {
        const res = await fetchFn(`${baseUrl}/health`, {
          method: "GET",
          signal
        })
        if (!res.ok) return null
        const body: unknown = await res.json()
        return opts.parseHealth(body)
      },
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.catch(() => Effect.succeed(Option.none<THealth | null>()))
    )
    return Option.getOrElse(resultOpt, () => null)
  }
)

export function probeSidecarHealth<THealth>(
  portOrUrl: number | string,
  opts: ProbeSidecarHealthOptions<THealth>
): Promise<THealth | null> {
  return sidecarSharedRuntime.runPromise(probeSidecarHealthEffect(portOrUrl, opts))
}

interface SupervisorMutableState {
  readonly child: ChildProcess | null
  readonly stopping: boolean
}

export interface HttpSidecarSupervisorApi<THealth = Record<string, unknown>> {
  readonly name: string
  readonly pidFilePath: string | null
  readonly portFilePath: string | null
  readonly getChildProcess: Effect.Effect<ChildProcess | null>
  readonly getChildPid: Effect.Effect<number | null>
  readonly getIsStopping: Effect.Effect<boolean>
  readonly readSavedPidEffect: Effect.Effect<number | null>
  readonly readSavedPortEffect: Effect.Effect<number | null>
  readonly probeHealthEffect: (
    portOrUrl: number | string,
    timeoutMs?: number
  ) => Effect.Effect<THealth | null>
  readonly findFreePortEffect: (
    preferredPort?: number | null
  ) => Effect.Effect<number, SidecarPortUnavailableError>
  readonly spawnAndWaitForHealthEffect: (
    spec: HttpSidecarSpawnSpec
  ) => Effect.Effect<
    HttpSidecarBootResult<THealth>,
    SidecarSpawnError | SidecarEarlyExitError | SidecarHealthTimeoutError
  >
  /**
   * Acquires a sidecar process tied to an Effect `Scope`, guaranteeing
   * `SIGTERM -> SIGKILL` teardown and runfile cleanup when the scope closes.
   */
  readonly acquireScopedProcess: (
    spec: HttpSidecarSpawnSpec
  ) => Effect.Effect<
    HttpSidecarBootResult<THealth>,
    SidecarSpawnError | SidecarEarlyExitError | SidecarHealthTimeoutError,
    Scope.Scope
  >
  readonly stopProcessEffect: (opts?: {
    readonly externalPid?: number | null | undefined
  }) => Effect.Effect<void>
  readonly cleanupRunFilesEffect: Effect.Effect<void>
}

export class HttpSidecarSupervisorService extends Context.Service<
  HttpSidecarSupervisorService,
  HttpSidecarSupervisorApi<Record<string, unknown>>
>()("@openagentsinc/agent/HttpSidecarSupervisorService") {}

/**
 * Constructs an Effect-native `HttpSidecarSupervisorApi` with typed errors,
 * `Ref`-tracked process ownership, and `Effect.acquireRelease` scoped process cleanup.
 */
export const makeHttpSidecarSupervisorEffect = Effect.fn(
  "HttpSidecarSupervisor.make"
)(function* <THealth = Record<string, unknown>>(
  opts: HttpSidecarSupervisorOptions<THealth>
): Effect.fn.Return<HttpSidecarSupervisorApi<THealth>> {
  const name = opts.name
  const parseHealth = opts.parseHealth
  const fetchFn = opts.fetchFn ?? fetch
  const platform = opts.platform ?? process.platform
  const defaultPort = opts.defaultPort
  const portRangeStart = opts.portRangeStart
  const portRangeEnd = opts.portRangeEnd
  const allowEphemeralPortFallback = opts.allowEphemeralPortFallback ?? false
  const healthPollMs = opts.healthPollMs ?? 200
  const bootTimeoutMs = opts.bootTimeoutMs ?? 60_000
  const stopTimeoutMs = opts.stopTimeoutMs ?? 3_000
  const pidFilePath = opts.pidFilePath ?? null
  const portFilePath = opts.portFilePath ?? null
  const defaultBindToParent = opts.bindToParentProcess ?? true
  const defaultParentPid = opts.parentPid ?? null
  const probeHelpFn = opts.probeBinaryHelp ?? probeSidecarBinaryHelpText

  const stateRef = yield* Ref.make<SupervisorMutableState>({
    child: null,
    stopping: false
  })

  const cleanupRunFilesEffect = Effect.gen(function* () {
    if (pidFilePath) {
      yield* Effect.tryPromise({
        try: () => fsp.rm(pidFilePath, { force: true }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((reason) =>
          Effect.logDebug("HttpSidecarSupervisor failed removing pidFile", {
            name,
            pidFilePath,
            reason
          })
        )
      )
    }
    if (portFilePath) {
      yield* Effect.tryPromise({
        try: () => fsp.rm(portFilePath, { force: true }),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((reason) =>
          Effect.logDebug("HttpSidecarSupervisor failed removing portFile", {
            name,
            portFilePath,
            reason
          })
        )
      )
    }
  }).pipe(Effect.withSpan("HttpSidecarSupervisor.cleanupRunFiles"))

  const readSavedPidEffect = Effect.gen(function* () {
    const state = yield* Ref.get(stateRef)
    if (state.child?.pid) {
      return state.child.pid
    }
    if (!pidFilePath) return null
    return yield* Effect.try({
      try: () => {
        const raw = fs.readFileSync(pidFilePath, "utf8").trim()
        const pid = Number.parseInt(raw, 10)
        return Number.isInteger(pid) && pid > 0 ? pid : null
      },
      catch: () => null
    }).pipe(Effect.catch(() => Effect.succeed<number | null>(null)))
  }).pipe(Effect.withSpan("HttpSidecarSupervisor.readSavedPid"))

  const readSavedPortEffect = Effect.gen(function* () {
    if (!portFilePath) return null
    return yield* Effect.try({
      try: () => parseValidPort(fs.readFileSync(portFilePath, "utf8")),
      catch: () => null
    }).pipe(Effect.catch(() => Effect.succeed<number | null>(null)))
  }).pipe(Effect.withSpan("HttpSidecarSupervisor.readSavedPort"))

  const probeHealthEffect = Effect.fn("HttpSidecarSupervisor.probeHealth")(
    function* (portOrUrl: number | string, timeoutMs = 1500) {
      return yield* probeSidecarHealthEffect(portOrUrl, {
        timeoutMs,
        fetchFn,
        parseHealth
      })
    }
  )

  const findFreePortEffect = Effect.fn("HttpSidecarSupervisor.findFreePort")(
    function* (preferredPort?: number | null) {
      return yield* findFreeLocalPortEffect({
        preferredPort: preferredPort ?? defaultPort ?? null,
        rangeStart: portRangeStart,
        rangeEnd: portRangeEnd,
        allowEphemeralFallback: allowEphemeralPortFallback,
        label: name
      })
    }
  )

  const stopProcessEffect = Effect.fn("HttpSidecarSupervisor.stopProcess")(
    function* (stopOpts?: { readonly externalPid?: number | null | undefined }) {
      yield* Ref.update(stateRef, (s) => ({ ...s, stopping: true }))
      yield* Effect.ensuring(
        Effect.gen(function* () {
          const prev = yield* Ref.getAndUpdate(stateRef, (s) => ({ ...s, child: null }))
          const child = prev.child
          const savedPid = yield* readSavedPidEffect
          const pid = child?.pid ?? stopOpts?.externalPid ?? savedPid

          if (pid !== null && isProcessAlive(pid)) {
            const exitedDeferred = yield* Deferred.make<void>()
            if (child) {
              if (child.exitCode !== null || child.signalCode !== null) {
                yield* Deferred.succeed(exitedDeferred, undefined)
              } else {
                child.once("exit", () => {
                  sidecarSharedRuntime.runSync(Deferred.succeed(exitedDeferred, undefined))
                })
              }
            }

            yield* Effect.try({
              try: () => {
                if (platform === "win32") {
                  process.kill(pid)
                } else {
                  process.kill(pid, "SIGTERM")
                }
              },
              catch: (err) => (err instanceof Error ? err.message : String(err))
            }).pipe(
              Effect.catch((reason) =>
                Effect.logDebug("HttpSidecarSupervisor SIGTERM skipped (already exited)", {
                  name,
                  pid,
                  reason
                })
              )
            )

            const deadline = Date.now() + stopTimeoutMs
            while (Date.now() < deadline && isProcessAlive(pid)) {
              if (child) {
                yield* Deferred.await(exitedDeferred).pipe(
                  Effect.timeoutOption(Duration.millis(50))
                )
              } else {
                yield* Effect.sleep(Duration.millis(50))
              }
            }

            if (isProcessAlive(pid)) {
              yield* Effect.try({
                try: () => {
                  process.kill(pid, "SIGKILL")
                },
                catch: (err) => (err instanceof Error ? err.message : String(err))
              }).pipe(
                Effect.catch((reason) =>
                  Effect.logDebug("HttpSidecarSupervisor SIGKILL skipped (already exited)", {
                    name,
                    pid,
                    reason
                  })
                )
              )
              if (child) {
                yield* Deferred.await(exitedDeferred).pipe(
                  Effect.timeoutOption(Duration.millis(500))
                )
              }
            }
          }

          yield* cleanupRunFilesEffect
        }),
        Ref.update(stateRef, (s) => ({ ...s, stopping: false }))
      )
    }
  )

  const spawnAndWaitForHealthEffect = Effect.fn(
    "HttpSidecarSupervisor.spawnAndWaitForHealth"
  )(function* (spec: HttpSidecarSpawnSpec) {
    if (spec.runDir) {
      yield* Effect.tryPromise({
        try: () => fsp.mkdir(spec.runDir!, { recursive: true }),
        catch: (err) =>
          new SidecarSpawnError({
            sidecarName: name,
            command: spec.command,
            message: `Failed to create runDir for ${name}: ${err instanceof Error ? err.message : String(err)}`,
            cause: err
          })
      })
    }
    yield* Effect.tryPromise({
      try: () => fsp.mkdir(path.dirname(spec.logFilePath), { recursive: true }),
      catch: (err) =>
        new SidecarSpawnError({
          sidecarName: name,
          command: spec.command,
          message: `Failed to create log directory for ${name}: ${err instanceof Error ? err.message : String(err)}`,
          cause: err
        })
    })

    let effectiveArgs: ReadonlyArray<string> = spec.args
    const shouldBindParent = spec.bindToParentProcess ?? defaultBindToParent
    const candidateParentPid = spec.parentPid ?? defaultParentPid ?? process.pid
    if (
      shouldBindParent &&
      Number.isInteger(candidateParentPid) &&
      candidateParentPid > 0 &&
      !argsAlreadyIncludeParentPid(spec.args)
    ) {
      const supportsParentPid = yield* Effect.tryPromise({
        try: () => sidecarBinarySupportsFlag(spec.command, "--parent-pid", probeHelpFn),
        catch: () => false
      }).pipe(Effect.catch(() => Effect.succeed(false)))
      if (supportsParentPid) {
        effectiveArgs = [...spec.args, "--parent-pid", String(candidateParentPid)]
      }
    }

    let child: ChildProcess
    let logStream: fs.WriteStream | null = null
    const recentOutputLines: Array<string> = []
    const pushRecentLine = (line: string): void => {
      const clean = line.trim()
      if (!clean) return
      recentOutputLines.push(clean)
      if (recentOutputLines.length > 64) {
        recentOutputLines.splice(0, recentOutputLines.length - 64)
      }
    }
    let childClosed = false
    const childClosedDeferred = yield* Deferred.make<void>()
    const pendingStreamBuffers: Array<() => void> = []

    if (spec.onLogLine) {
      logStream = fs.createWriteStream(spec.logFilePath, { flags: "a" })
      logStream.on("error", () => {})
      child = yield* Effect.try({
        try: () =>
          spawn(spec.command, [...effectiveArgs], {
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            ...(spec.env ? { env: spec.env } : {})
          }),
        catch: (err) => {
          logStream?.end()
          return new SidecarSpawnError({
            sidecarName: name,
            command: spec.command,
            message: `Failed to spawn ${name}: ${err instanceof Error ? err.message : String(err)}`,
            cause: err
          })
        }
      })
      const onLine = spec.onLogLine
      const attachStream = (stream: NodeJS.ReadableStream | null | undefined) => {
        if (!stream) return
        let buf = ""
        const flushTail = () => {
          const tail = buf.replace(/\r$/, "")
          buf = ""
          if (tail.length > 0) {
            pushRecentLine(tail)
            try {
              onLine(tail)
            } catch {
              // Isolate listener exceptions from child lifecycle.
            }
          }
        }
        pendingStreamBuffers.push(flushTail)
        stream.on("data", (chunk: Buffer | string) => {
          const text = typeof chunk === "string" ? chunk : chunk.toString("utf8")
          logStream?.write(text)
          buf += text
          let nl = buf.indexOf("\n")
          while (nl !== -1) {
            const rawLine = buf.slice(0, nl).replace(/\r$/, "")
            buf = buf.slice(nl + 1)
            if (rawLine.length > 0) {
              pushRecentLine(rawLine)
              try {
                onLine(rawLine)
              } catch {
                // Isolate listener exceptions from child lifecycle.
              }
            }
            nl = buf.indexOf("\n")
          }
        })
        stream.on("end", flushTail)
      }
      attachStream(child.stdout)
      attachStream(child.stderr)
      child.once("close", () => {
        for (const flush of pendingStreamBuffers) flush()
        childClosed = true
        sidecarSharedRuntime.runSync(Deferred.succeed(childClosedDeferred, undefined))
        logStream?.end()
        logStream = null
      })
    } else {
      const logFd = yield* Effect.try({
        try: () => fs.openSync(spec.logFilePath, "a"),
        catch: (err) =>
          new SidecarSpawnError({
            sidecarName: name,
            command: spec.command,
            message: `Failed to open log file for ${name}: ${err instanceof Error ? err.message : String(err)}`,
            cause: err
          })
      })
      child = yield* Effect.try({
        try: () =>
          spawn(spec.command, [...effectiveArgs], {
            stdio: ["ignore", logFd, logFd],
            windowsHide: true,
            ...(spec.env ? { env: spec.env } : {})
          }),
        catch: (err) => {
          fs.closeSync(logFd)
          return new SidecarSpawnError({
            sidecarName: name,
            command: spec.command,
            message: `Failed to spawn ${name}: ${err instanceof Error ? err.message : String(err)}`,
            cause: err
          })
        }
      })
      fs.closeSync(logFd)
      child.once("close", () => {
        childClosed = true
        sidecarSharedRuntime.runSync(Deferred.succeed(childClosedDeferred, undefined))
      })
    }

    yield* Ref.update(stateRef, (s) => ({ ...s, child }))
    spec.onSpawned?.(child)

    const pid = child.pid ?? null
    if (pid !== null) {
      if (pidFilePath) {
        yield* Effect.tryPromise({
          try: () => fsp.writeFile(pidFilePath, `${pid}\n`, "utf8"),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(
          Effect.catch((reason) =>
            Effect.logDebug("HttpSidecarSupervisor failed writing pidFile", {
              name,
              pidFilePath,
              reason
            })
          )
        )
      }
      if (portFilePath) {
        yield* Effect.tryPromise({
          try: () => fsp.writeFile(portFilePath, `${spec.port}\n`, "utf8"),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(
          Effect.catch((reason) =>
            Effect.logDebug("HttpSidecarSupervisor failed writing portFile", {
              name,
              portFilePath,
              reason
            })
          )
        )
      }
    }

    let exitedEarly = false
    let becameHealthy = false
    let exitCode: number | null = null
    let exitSignal: NodeJS.Signals | null = null
    let spawnErrMessage: string | null = null

    child.once("error", (err: Error) => {
      spawnErrMessage = err.message
      exitedEarly = true
    })

    const childExitDeferred = yield* Deferred.make<{
      readonly code: number | null
      readonly signal: NodeJS.Signals | null
    }>()
    yield* Effect.forkDetach(
      Effect.gen(function* () {
        const { code, signal } = yield* Deferred.await(childExitDeferred)
        const state = yield* Ref.get(stateRef)
        if (state.child === child) {
          yield* Ref.set(stateRef, { ...state, child: null })
        }
        if (state.stopping) return
        if (becameHealthy) {
          yield* cleanupRunFilesEffect
          spec.onExitAfterReady?.(code, signal)
        }
      })
    )

    child.once("exit", (code, sig) => {
      exitedEarly = true
      exitCode = code
      exitSignal = sig
      sidecarSharedRuntime.runSync(Deferred.succeed(childExitDeferred, { code, signal: sig }))
    })

    const tailCount = spec.logTailLines ?? 5
    const collectTailLinesEffect = Effect.gen(function* () {
      if (!childClosed) {
        yield* Deferred.await(childClosedDeferred).pipe(
          Effect.timeoutOption(Duration.millis(150))
        )
      }
      for (const flush of pendingStreamBuffers) flush()
      if (recentOutputLines.length > 0) {
        return recentOutputLines.slice(-tailCount)
      }
      return yield* readLogTailEffect(spec.logFilePath, tailCount)
    })

    const deadline = Date.now() + bootTimeoutMs
    while (Date.now() < deadline) {
      if (exitedEarly) {
        yield* cleanupRunFilesEffect
        const tail = yield* collectTailLinesEffect
        const detail =
          spawnErrMessage ??
          `exited with code=${exitCode ?? "null"}, signal=${exitSignal ?? "none"}`
        const logSummary = tail.length > 0 ? `\nLast log lines:\n${tail.join("\n")}` : ""
        return yield* new SidecarEarlyExitError({
          sidecarName: name,
          exitCode,
          exitSignal,
          logTail: [...tail],
          message: `${name} failed during startup (${detail}).${logSummary}`
        })
      }

      const health = yield* probeHealthEffect(spec.port, Math.min(1500, healthPollMs * 5))
      if (health !== null) {
        becameHealthy = true
        return {
          port: spec.port,
          pid: child.pid ?? null,
          health,
          child
        }
      }

      yield* Effect.sleep(Duration.millis(healthPollMs))
    }

    yield* stopProcessEffect()
    const tail = yield* collectTailLinesEffect
    const logSummary = tail.length > 0 ? `\nLast log lines:\n${tail.join("\n")}` : ""
    return yield* new SidecarHealthTimeoutError({
      sidecarName: name,
      timeoutMs: bootTimeoutMs,
      logTail: [...tail],
      message: `${name} did not become healthy within ${bootTimeoutMs} ms.${logSummary}`
    })
  })

  const acquireScopedProcess = (spec: HttpSidecarSpawnSpec) =>
    Effect.acquireRelease(spawnAndWaitForHealthEffect(spec), () => stopProcessEffect())

  return {
    name,
    pidFilePath,
    portFilePath,
    getChildProcess: Ref.get(stateRef).pipe(Effect.map((s) => s.child)),
    getChildPid: Ref.get(stateRef).pipe(Effect.map((s) => s.child?.pid ?? null)),
    getIsStopping: Ref.get(stateRef).pipe(Effect.map((s) => s.stopping)),
    readSavedPidEffect,
    readSavedPortEffect,
    probeHealthEffect,
    findFreePortEffect,
    spawnAndWaitForHealthEffect,
    acquireScopedProcess,
    stopProcessEffect,
    cleanupRunFilesEffect
  }
})

/**
 * Builds a scoped `Layer` providing `HttpSidecarSupervisorService`. When the
 * enclosing `Scope` closes, any owned sidecar child process is automatically terminated.
 */
export const makeHttpSidecarSupervisorLayer = (
  opts: HttpSidecarSupervisorOptions<Record<string, unknown>>
): Layer.Layer<HttpSidecarSupervisorService> =>
  Layer.effect(
    HttpSidecarSupervisorService,
    Effect.acquireRelease(makeHttpSidecarSupervisorEffect(opts), (api) =>
      api.stopProcessEffect()
    )
  )

/**
 * Compatibility facade over the Effect v4 `HttpSidecarSupervisorApi` for callers
 * that still operate on `Promise` boundaries, while exposing `*Effect` and
 * `acquireScopedProcess` methods for Effect-native composition.
 */
export class HttpSidecarSupervisor<THealth = Record<string, unknown>> {
  readonly name: string
  readonly pidFilePath: string | null
  readonly portFilePath: string | null
  readonly api: HttpSidecarSupervisorApi<THealth>
  private readonly runtime = ManagedRuntime.make(Layer.empty)

  private inFlightBoot: Promise<unknown> | null = null
  private inFlightKey: string | null = null

  constructor(opts: HttpSidecarSupervisorOptions<THealth>) {
    this.api = this.runtime.runSync(makeHttpSidecarSupervisorEffect(opts))
    this.name = this.api.name
    this.pidFilePath = this.api.pidFilePath
    this.portFilePath = this.api.portFilePath
  }

  get childProcess(): ChildProcess | null {
    return this.runtime.runSync(this.api.getChildProcess)
  }

  get childPid(): number | null {
    return this.runtime.runSync(this.api.getChildPid)
  }

  get isStopping(): boolean {
    return this.runtime.runSync(this.api.getIsStopping)
  }

  readSavedPid(): number | null {
    return this.runtime.runSync(this.api.readSavedPidEffect)
  }

  readSavedPort(): number | null {
    return this.runtime.runSync(this.api.readSavedPortEffect)
  }

  probeHealthEffect(portOrUrl: number | string, timeoutMs = 1500): Effect.Effect<THealth | null> {
    return this.api.probeHealthEffect(portOrUrl, timeoutMs)
  }

  async probeHealth(portOrUrl: number | string, timeoutMs = 1500): Promise<THealth | null> {
    return await this.runtime.runPromise(this.api.probeHealthEffect(portOrUrl, timeoutMs))
  }

  findFreePortEffect(
    preferredPort?: number | null
  ): Effect.Effect<number, SidecarPortUnavailableError> {
    return this.api.findFreePortEffect(preferredPort)
  }

  async findFreePort(preferredPort?: number | null): Promise<number> {
    return await this.runtime.runPromise(this.api.findFreePortEffect(preferredPort))
  }

  /**
   * Deduplicates concurrent boot calls sharing `key`, and awaits any in-flight boot
   * with a different `key` before starting the new boot sequence.
   */
  async runSingleFlight<TResult>(key: string, bootFn: () => Promise<TResult>): Promise<TResult> {
    if (this.inFlightBoot && this.inFlightKey === key) {
      return (await this.inFlightBoot) as TResult
    }
    if (this.inFlightBoot) {
      await this.inFlightBoot.catch(() => {})
    }
    const promise = bootFn().finally(() => {
      if (this.inFlightBoot === promise) {
        this.inFlightBoot = null
        this.inFlightKey = null
      }
    })
    this.inFlightBoot = promise
    this.inFlightKey = key
    return await promise
  }

  spawnAndWaitForHealthEffect(
    spec: HttpSidecarSpawnSpec
  ): Effect.Effect<
    HttpSidecarBootResult<THealth>,
    SidecarSpawnError | SidecarEarlyExitError | SidecarHealthTimeoutError
  > {
    return this.api.spawnAndWaitForHealthEffect(spec)
  }

  acquireScopedProcess(
    spec: HttpSidecarSpawnSpec
  ): Effect.Effect<
    HttpSidecarBootResult<THealth>,
    SidecarSpawnError | SidecarEarlyExitError | SidecarHealthTimeoutError,
    Scope.Scope
  > {
    return this.api.acquireScopedProcess(spec)
  }

  async spawnAndWaitForHealth(
    spec: HttpSidecarSpawnSpec
  ): Promise<HttpSidecarBootResult<THealth>> {
    return await this.runtime.runPromise(this.api.spawnAndWaitForHealthEffect(spec))
  }

  stopProcessEffect(opts?: {
    readonly externalPid?: number | null | undefined
  }): Effect.Effect<void> {
    return this.api.stopProcessEffect(opts)
  }

  async stopProcess(opts?: { readonly externalPid?: number | null | undefined }): Promise<void> {
    return await this.runtime.runPromise(this.api.stopProcessEffect(opts))
  }

  cleanupRunFilesEffect(): Effect.Effect<void> {
    return this.api.cleanupRunFilesEffect
  }

  async cleanupRunFiles(): Promise<void> {
    return await this.runtime.runPromise(this.api.cleanupRunFilesEffect)
  }
}
