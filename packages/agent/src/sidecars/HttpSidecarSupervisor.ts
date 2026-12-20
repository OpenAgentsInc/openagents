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
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  ManagedRuntime,
  Ref,
  type Scope
} from "effect"
import {
  abortSidecarRequests,
  abortSidecarRequestsEffect,
  argsAlreadyIncludeParentPid,
  DEFAULT_SIDECAR_ABORT_TIMEOUT_MS,
  DEFAULT_SIDECAR_DRAIN_POLL_MS,
  DEFAULT_SIDECAR_DRAIN_TIMEOUT_MS,
  DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS,
  extractSidecarInFlightRequests,
  extractSidecarResidencyTelemetry,
  mergeSidecarResidencyTelemetry,
  extractSidecarSandboxAttestation,
  findFreeLocalPort,
  findFreeLocalPortEffect,
  gracefulStopSidecar,
  gracefulStopSidecarEffect,
  isPortAvailable,
  isPortAvailableEffect,
  isProcessAlive,
  parseValidPort,
  probeSidecarBinaryHelpText,
  probeSidecarHealth,
  probeSidecarHealthEffect,
  probeSidecarResidency,
  probeSidecarResidencyEffect,
  readLogTail,
  readLogTailEffect,
  sidecarBinarySupportsFlag,
  sidecarSharedRuntime,
  type FindFreePortOptions,
  type GracefulStopSidecarOptions,
  type GracefulStopSidecarResult,
  type ProbeSidecarHealthOptions,
  type SidecarAbortOutcome,
  type SidecarAbortResult,
  type SidecarDiagnosticsSnapshot,
  type SidecarResidencyTelemetry,
  type SidecarSandboxAttestation
} from "./httpSidecarDrainAndTelemetry.ts"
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


export {
  abortSidecarRequests,
  abortSidecarRequestsEffect,
  DEFAULT_SIDECAR_ABORT_TIMEOUT_MS,
  DEFAULT_SIDECAR_DRAIN_POLL_MS,
  DEFAULT_SIDECAR_DRAIN_TIMEOUT_MS,
  DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS,
  extractSidecarInFlightRequests,
  extractSidecarResidencyTelemetry,
  mergeSidecarResidencyTelemetry,
  extractSidecarSandboxAttestation,
  findFreeLocalPort,
  findFreeLocalPortEffect,
  gracefulStopSidecar,
  gracefulStopSidecarEffect,
  isPortAvailable,
  isPortAvailableEffect,
  isProcessAlive,
  parseValidPort,
  probeSidecarBinaryHelpText,
  probeSidecarHealth,
  probeSidecarHealthEffect,
  probeSidecarResidency,
  probeSidecarResidencyEffect,
  readLogTail,
  readLogTailEffect,
  sidecarBinarySupportsFlag,
  type FindFreePortOptions,
  type GracefulStopSidecarOptions,
  type GracefulStopSidecarResult,
  type ProbeSidecarHealthOptions,
  type SidecarAbortOutcome,
  type SidecarAbortResult,
  type SidecarDiagnosticsSnapshot,
  type SidecarResidencyTelemetry,
  type SidecarSandboxAttestation
}

export interface HttpSidecarStopOptions {
  readonly externalPid?: number | null | undefined
  readonly port?: number | null | undefined
  readonly abortTimeoutMs?: number | undefined
  readonly drainTimeoutMs?: number | undefined
  readonly drainPollMs?: number | undefined
  readonly sigtermTimeoutMs?: number | undefined
  readonly skipAbortDrain?: boolean | undefined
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
  readonly abortTimeoutMs?: number | undefined
  readonly drainTimeoutMs?: number | undefined
  readonly drainPollMs?: number | undefined
  readonly sigtermTimeoutMs?: number | undefined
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


interface SupervisorMutableState {
  readonly child: ChildProcess | null
  readonly port: number | null
  readonly stopping: boolean
  readonly residency: SidecarResidencyTelemetry | null
  readonly lastStopResult: GracefulStopSidecarResult | null
}

export interface HttpSidecarSupervisorApi<THealth = Record<string, unknown>> {
  readonly name: string
  readonly pidFilePath: string | null
  readonly portFilePath: string | null
  readonly getChildProcess: Effect.Effect<ChildProcess | null>
  readonly getChildPid: Effect.Effect<number | null>
  readonly getIsStopping: Effect.Effect<boolean>
  readonly getDiagnosticsSnapshotEffect: Effect.Effect<SidecarDiagnosticsSnapshot>
  readonly probeDiagnosticsEffect: (
    portOrUrl?: number | string | null,
    timeoutMs?: number
  ) => Effect.Effect<SidecarDiagnosticsSnapshot>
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
   * `POST /v1/abort` -> drain -> `SIGTERM` -> `SIGKILL` teardown and runfile cleanup when the scope closes.
   */
  readonly acquireScopedProcess: (
    spec: HttpSidecarSpawnSpec
  ) => Effect.Effect<
    HttpSidecarBootResult<THealth>,
    SidecarSpawnError | SidecarEarlyExitError | SidecarHealthTimeoutError,
    Scope.Scope
  >
  readonly stopProcessEffect: (opts?: HttpSidecarStopOptions) => Effect.Effect<void>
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
  const defaultAbortTimeoutMs = opts.abortTimeoutMs ?? DEFAULT_SIDECAR_ABORT_TIMEOUT_MS
  const defaultDrainTimeoutMs = opts.drainTimeoutMs ?? DEFAULT_SIDECAR_DRAIN_TIMEOUT_MS
  const defaultDrainPollMs = opts.drainPollMs ?? DEFAULT_SIDECAR_DRAIN_POLL_MS
  const defaultSigtermTimeoutMs =
    opts.sigtermTimeoutMs ?? opts.stopTimeoutMs ?? DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS
  const pidFilePath = opts.pidFilePath ?? null
  const portFilePath = opts.portFilePath ?? null
  const defaultBindToParent = opts.bindToParentProcess ?? true
  const defaultParentPid = opts.parentPid ?? null
  const probeHelpFn = opts.probeBinaryHelp ?? probeSidecarBinaryHelpText

  const stateRef = yield* Ref.make<SupervisorMutableState>({
    child: null,
    port: null,
    stopping: false,
    residency: null,
    lastStopResult: null
  })

  const recordRawResidencyBody = (rawBody: unknown): void => {
    const tel = extractSidecarResidencyTelemetry(rawBody)
    if (tel) {
      sidecarSharedRuntime.runSync(
        Ref.update(stateRef, (s) => ({
          ...s,
          residency: mergeSidecarResidencyTelemetry(s.residency, tel)
        }))
      )
    }
  }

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
        parseHealth,
        onRawBody: recordRawResidencyBody
      })
    }
  )

  const getDiagnosticsSnapshotEffect: Effect.Effect<SidecarDiagnosticsSnapshot> = Effect.gen(
    function* () {
      const state = yield* Ref.get(stateRef)
      const savedPid = state.child?.pid ? state.child.pid : yield* readSavedPidEffect
      const savedPort = state.port !== null ? state.port : yield* readSavedPortEffect
      return {
        name,
        pid: savedPid,
        port: savedPort,
        stopping: state.stopping,
        residency: state.residency,
        lastStopResult: state.lastStopResult
      }
    }
  )

  const probeDiagnosticsEffect = Effect.fn("HttpSidecarSupervisor.probeDiagnostics")(
    function* (portOrUrl?: number | string | null, timeoutMs = 1_000) {
      const snapBefore = yield* getDiagnosticsSnapshotEffect
      const target = portOrUrl ?? snapBefore.port
      if (target !== null && target !== undefined) {
        const liveTel = yield* probeSidecarResidencyEffect(target, {
          timeoutMs,
          fetchFn
        })
        if (liveTel) {
          yield* Ref.update(stateRef, (s) => ({
            ...s,
            residency: mergeSidecarResidencyTelemetry(s.residency, liveTel)
          }))
        }
      }
      return yield* getDiagnosticsSnapshotEffect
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
    function* (stopOpts?: HttpSidecarStopOptions) {
      yield* Ref.update(stateRef, (s) => ({ ...s, stopping: true }))
      yield* Effect.ensuring(
        Effect.gen(function* () {
          const prev = yield* Ref.getAndUpdate(stateRef, (s) => ({
            ...s,
            child: null,
            port: null
          }))
          const child = prev.child
          const savedPid = yield* readSavedPidEffect
          const savedPort = yield* readSavedPortEffect
          const pid = child?.pid ?? stopOpts?.externalPid ?? savedPid
          const targetPort = stopOpts?.port ?? prev.port ?? savedPort

          if ((pid !== null && isProcessAlive(pid)) || stopOpts?.port !== undefined) {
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

            const stopRes = yield* gracefulStopSidecarEffect({
              name,
              port: targetPort,
              pids: pid !== null ? [pid] : [],
              fetchFn,
              platform,
              abortTimeoutMs: stopOpts?.abortTimeoutMs ?? defaultAbortTimeoutMs,
              drainTimeoutMs: stopOpts?.drainTimeoutMs ?? defaultDrainTimeoutMs,
              drainPollMs: stopOpts?.drainPollMs ?? defaultDrainPollMs,
              sigtermTimeoutMs: stopOpts?.sigtermTimeoutMs ?? defaultSigtermTimeoutMs,
              sigkillWaitMs: 500,
              skipAbortDrain: stopOpts?.skipAbortDrain,
              onResidencyTelemetry: recordRawResidencyBody,
              waitPidSliceEffect: (ms) =>
                child
                  ? Deferred.await(exitedDeferred).pipe(
                      Effect.timeoutOption(Duration.millis(ms)),
                      Effect.asVoid
                    )
                  : Effect.sleep(Duration.millis(ms))
            })

            yield* Ref.update(stateRef, (s) => ({
              ...s,
              lastStopResult: stopRes
            }))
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
            } catch (listenerErr) {
              void listenerErr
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
              } catch (listenerErr) {
                void listenerErr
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
      const logHandle = yield* Effect.tryPromise({
        try: () => fsp.open(spec.logFilePath, "a"),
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
            stdio: ["ignore", logHandle.fd, logHandle.fd],
            windowsHide: true,
            ...(spec.env ? { env: spec.env } : {})
          }),
        catch: (err) =>
          new SidecarSpawnError({
            sidecarName: name,
            command: spec.command,
            message: `Failed to spawn ${name}: ${err instanceof Error ? err.message : String(err)}`,
            cause: err
          })
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            void logHandle.close().catch((closeErr) => {
              void closeErr
            })
          })
        )
      )
      child.once("close", () => {
        childClosed = true
        sidecarSharedRuntime.runSync(Deferred.succeed(childClosedDeferred, undefined))
      })
    }

    yield* Ref.update(stateRef, (s) => ({
      ...s,
      child,
      port: spec.port,
      residency: null
    }))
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
          yield* Ref.set(stateRef, { ...state, child: null, port: null })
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

    const startedBootAt = yield* Clock.currentTimeMillis
    const deadline = startedBootAt + bootTimeoutMs
    while ((yield* Clock.currentTimeMillis) < deadline) {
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

    // Boot timed out before becoming healthy: skip /v1/abort drain and terminate process directly
    yield* stopProcessEffect({ skipAbortDrain: true })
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
    getDiagnosticsSnapshotEffect,
    probeDiagnosticsEffect,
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

  getDiagnosticsSnapshot(): SidecarDiagnosticsSnapshot {
    return this.runtime.runSync(this.api.getDiagnosticsSnapshotEffect)
  }

  async probeDiagnostics(
    portOrUrl?: number | string | null,
    timeoutMs = 1_000
  ): Promise<SidecarDiagnosticsSnapshot> {
    return await this.runtime.runPromise(this.api.probeDiagnosticsEffect(portOrUrl, timeoutMs))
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

  stopProcessEffect(opts?: HttpSidecarStopOptions): Effect.Effect<void> {
    return this.api.stopProcessEffect(opts)
  }

  async stopProcess(opts?: HttpSidecarStopOptions): Promise<void> {
    return await this.runtime.runPromise(this.api.stopProcessEffect(opts))
  }

  cleanupRunFilesEffect(): Effect.Effect<void> {
    return this.api.cleanupRunFilesEffect
  }

  async cleanupRunFiles(): Promise<void> {
    return await this.runtime.runPromise(this.api.cleanupRunFilesEffect)
  }
}
