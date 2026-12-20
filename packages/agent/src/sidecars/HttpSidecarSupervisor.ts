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
import { Clock, Context, Deferred, Duration, Effect, Layer, ManagedRuntime, Option, Ref, type Scope } from "effect"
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
  readonly onRawBody?: ((body: unknown) => void) | undefined
}

export const DEFAULT_SIDECAR_ABORT_TIMEOUT_MS = 1_500 as const
export const DEFAULT_SIDECAR_DRAIN_TIMEOUT_MS = 10_000 as const
export const DEFAULT_SIDECAR_DRAIN_POLL_MS = 50 as const
export const DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS = 5_000 as const

/**
 * Kernel-enforced post-weight-load self-confinement attestation exposed by
 * `psionic-*-serve` under `/server_info.sandbox` (`PBD-08` / `psionic#1292`).
 */
export interface SidecarSandboxAttestation {
  readonly confined: boolean
  readonly mechanism: string
  readonly trustManifestSha256: string | null
}

/**
 * Zero-sudo self-reported unified-memory / GPU residency, active-batch drain,
 * and kernel sandbox confinement telemetry exposed by `psionic-*-serve` on
 * `GET /health` and `GET /server_info` (`#14881`, `SYB-06`/`SYB-07`/`PBD-08`).
 */
export interface SidecarResidencyTelemetry {
  readonly inFlightRequests?: number | undefined
  readonly draining?: boolean | undefined
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly kernelCacheHit?: boolean | undefined
  readonly compileMs?: number | undefined
  readonly kernelCacheTimeoutFallbacks?: number | undefined
  readonly sandbox?: SidecarSandboxAttestation | undefined
}

export type SidecarAbortOutcome =
  | "drained"
  | "draining"
  | "unsupported"
  | "unreachable"
  | "timeout_or_error"
  | "skipped"

export interface SidecarAbortResult {
  readonly outcome: SidecarAbortOutcome
  readonly abortedRequests: number
  readonly inFlightRequests: number | null
  readonly draining: boolean
  readonly residency: SidecarResidencyTelemetry | null
}

export interface GracefulStopSidecarOptions {
  readonly name?: string | undefined
  readonly port?: number | null | undefined
  readonly baseUrl?: string | null | undefined
  readonly pids?: ReadonlyArray<number> | undefined
  readonly fetchFn?: typeof fetch | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly abortTimeoutMs?: number | undefined
  readonly drainTimeoutMs?: number | undefined
  readonly drainPollMs?: number | undefined
  readonly sigtermTimeoutMs?: number | undefined
  readonly sigkillWaitMs?: number | undefined
  readonly requestId?: string | undefined
  readonly skipAbortDrain?: boolean | undefined
  readonly wakeAcceptOnSigterm?: boolean | undefined
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
  readonly sendSignal?: ((pid: number, signal: "SIGTERM" | "SIGKILL") => void) | undefined
  readonly waitPidSliceEffect?: ((ms: number) => Effect.Effect<void>) | undefined
  readonly isPortStillServingEffect?: (() => Effect.Effect<boolean>) | undefined
  readonly onResidencyTelemetry?: ((telemetry: SidecarResidencyTelemetry) => void) | undefined
}

export interface GracefulStopSidecarResult {
  readonly abortOutcome: SidecarAbortOutcome
  readonly abortedRequests: number
  readonly drained: boolean
  readonly drainTimedOut: boolean
  readonly drainElapsedMs: number
  readonly sigtermSent: boolean
  readonly sigkillSent: boolean
  readonly totalElapsedMs: number
  readonly lastInFlightRequests: number | null
  readonly residency: SidecarResidencyTelemetry | null
}

export interface SidecarDiagnosticsSnapshot {
  readonly name: string
  readonly pid: number | null
  readonly port: number | null
  readonly stopping: boolean
  readonly residency: SidecarResidencyTelemetry | null
  readonly lastStopResult: GracefulStopSidecarResult | null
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

function normalizeSidecarRootUrl(portOrUrl: number | string | null | undefined): string | null {
  if (typeof portOrUrl === "number") {
    if (!Number.isInteger(portOrUrl) || portOrUrl < 1 || portOrUrl > 65535) return null
    return `http://127.0.0.1:${portOrUrl}`
  }
  if (typeof portOrUrl === "string") {
    const trimmed = portOrUrl.trim().replace(/\/v1\/?$/, "").replace(/\/+$/, "")
    return trimmed.length > 0 ? trimmed : null
  }
  return null
}

function readFiniteNonNegativeNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined
}

export function extractSidecarInFlightRequests(body: unknown): number | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined
  const rec = body as Record<string, unknown>
  const raw = rec["in_flight_requests"] ?? rec["inFlightRequests"] ?? rec["in_flight"]
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
    ? Math.trunc(raw)
    : undefined
}

export function extractSidecarSandboxAttestation(
  rawSandbox: unknown
): SidecarSandboxAttestation | undefined {
  if (typeof rawSandbox !== "object" || rawSandbox === null || Array.isArray(rawSandbox)) {
    return undefined
  }
  const sb = rawSandbox as Record<string, unknown>
  if (typeof sb["confined"] !== "boolean") {
    return undefined
  }
  const rawMech = sb["mechanism"]
  const mechanism =
    typeof rawMech === "string" && rawMech.trim().length > 0 ? rawMech.trim() : "none"
  const rawSha = sb["trust_manifest_sha256"] ?? sb["trustManifestSha256"]
  const trustManifestSha256 =
    typeof rawSha === "string" && rawSha.trim().length > 0 ? rawSha.trim() : null
  return {
    confined: sb["confined"],
    mechanism,
    trustManifestSha256
  }
}

/**
 * Extracts zero-sudo residency, drain, & kernel sandbox confinement telemetry from a `/health`,
 * `/server_info`, or `/v1/abort` JSON object. Returns `null` when none of the telemetry keys are present.
 */
export function extractSidecarResidencyTelemetry(body: unknown): SidecarResidencyTelemetry | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null
  const rec = body as Record<string, unknown>
  const inFlightRequests = extractSidecarInFlightRequests(rec)
  const draining = typeof rec["draining"] === "boolean" ? rec["draining"] : undefined
  const gpuResidentBytes = readFiniteNonNegativeNumber(
    rec["gpu_resident_bytes"] ?? rec["gpuResidentBytes"]
  )
  const hostAnonBytes = readFiniteNonNegativeNumber(
    rec["host_anon_bytes"] ?? rec["hostAnonBytes"]
  )
  const peakFootprintBytes = readFiniteNonNegativeNumber(
    rec["peak_footprint_bytes"] ?? rec["peakFootprintBytes"]
  )
  const kernelCacheHit =
    typeof rec["kernel_cache_hit"] === "boolean"
      ? rec["kernel_cache_hit"]
      : typeof rec["kernelCacheHit"] === "boolean"
        ? rec["kernelCacheHit"]
        : undefined
  const compileMs = readFiniteNonNegativeNumber(rec["compile_ms"] ?? rec["compileMs"])
  const rawFallbacks = readFiniteNonNegativeNumber(
    rec["kernel_cache_timeout_fallbacks"] ?? rec["kernelCacheTimeoutFallbacks"]
  )
  const kernelCacheTimeoutFallbacks =
    rawFallbacks !== undefined ? Math.trunc(rawFallbacks) : undefined
  const sandbox = extractSidecarSandboxAttestation(rec["sandbox"])

  if (
    inFlightRequests === undefined &&
    draining === undefined &&
    gpuResidentBytes === undefined &&
    hostAnonBytes === undefined &&
    peakFootprintBytes === undefined &&
    kernelCacheHit === undefined &&
    compileMs === undefined &&
    kernelCacheTimeoutFallbacks === undefined &&
    sandbox === undefined
  ) {
    return null
  }

  return {
    ...(inFlightRequests !== undefined ? { inFlightRequests } : {}),
    ...(draining !== undefined ? { draining } : {}),
    ...(gpuResidentBytes !== undefined ? { gpuResidentBytes } : {}),
    ...(hostAnonBytes !== undefined ? { hostAnonBytes } : {}),
    ...(peakFootprintBytes !== undefined ? { peakFootprintBytes } : {}),
    ...(kernelCacheHit !== undefined ? { kernelCacheHit } : {}),
    ...(compileMs !== undefined ? { compileMs } : {}),
    ...(kernelCacheTimeoutFallbacks !== undefined ? { kernelCacheTimeoutFallbacks } : {}),
    ...(sandbox !== undefined ? { sandbox } : {})
  }
}

export function mergeSidecarResidencyTelemetry(
  prev: SidecarResidencyTelemetry | null,
  next: SidecarResidencyTelemetry | null
): SidecarResidencyTelemetry | null {
  if (!next) return prev
  if (!prev) return next
  const mergedSandbox = next.sandbox ?? prev.sandbox
  const mergedFallbacks =
    next.kernelCacheTimeoutFallbacks ?? prev.kernelCacheTimeoutFallbacks
  return {
    ...prev,
    ...next,
    ...(prev.peakFootprintBytes !== undefined && next.peakFootprintBytes !== undefined
      ? { peakFootprintBytes: Math.max(prev.peakFootprintBytes, next.peakFootprintBytes) }
      : {}),
    ...(mergedFallbacks !== undefined ? { kernelCacheTimeoutFallbacks: mergedFallbacks } : {}),
    ...(mergedSandbox !== undefined ? { sandbox: mergedSandbox } : {})
  }
}

export const probeSidecarHealthEffect = Effect.fn("HttpSidecarSupervisor.probeSidecarHealth")(
  function* <THealth>(portOrUrl: number | string, opts: ProbeSidecarHealthOptions<THealth>) {
    const fetchFn = opts.fetchFn ?? fetch
    const timeoutMs = opts.timeoutMs ?? 1500
    const baseUrl =
      typeof portOrUrl === "number"
        ? `http://127.0.0.1:${portOrUrl}`
        : portOrUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")

    const controller = new AbortController()
    const resultOpt = yield* Effect.tryPromise({
      try: async () => {
        const res = await fetchFn(`${baseUrl}/health`, {
          method: "GET",
          signal: controller.signal
        })
        if (!res.ok) return null
        const body: unknown = await res.json()
        opts.onRawBody?.(body)
        return opts.parseHealth(body)
      },
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          controller.abort()
        })
      ),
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

/**
 * Probes `GET /server_info` (falling back to `GET /health`) on a loopback sidecar to read
 * zero-sudo residency (`gpu_resident_bytes`, `host_anon_bytes`, `peak_footprint_bytes`)
 * and active-batch (`in_flight_requests`, `draining`) telemetry (`#14881`).
 */
export const probeSidecarResidencyEffect = Effect.fn(
  "HttpSidecarSupervisor.probeSidecarResidency"
)(function* (
  portOrUrl: number | string,
  opts: {
    readonly timeoutMs?: number | undefined
    readonly fetchFn?: typeof fetch | undefined
  } = {}
) {
  const rootUrl = normalizeSidecarRootUrl(portOrUrl)
  if (!rootUrl) return null
  const fetchFn = opts.fetchFn ?? fetch
  const timeoutMs = Math.max(50, opts.timeoutMs ?? 1_000)

  for (const suffix of ["/server_info", "/health"] as const) {
    const controller = new AbortController()
    const telemetryOpt = yield* Effect.tryPromise({
      try: async () => {
        const res = await fetchFn(`${rootUrl}${suffix}`, {
          method: "GET",
          headers: { accept: "application/json" },
          signal: controller.signal
        })
        if (!res.ok) return null
        const body: unknown = await res.json()
        return extractSidecarResidencyTelemetry(body)
      },
      catch: () => null
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          controller.abort()
        })
      ),
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.catch(() => Effect.succeed(Option.none<SidecarResidencyTelemetry | null>()))
    )
    const telemetry = Option.getOrElse(telemetryOpt, () => null)
    if (telemetry !== null) {
      return telemetry
    }
  }
  return null
})

export function probeSidecarResidency(
  portOrUrl: number | string,
  opts?: {
    readonly timeoutMs?: number | undefined
    readonly fetchFn?: typeof fetch | undefined
  }
): Promise<SidecarResidencyTelemetry | null> {
  return sidecarSharedRuntime.runPromise(probeSidecarResidencyEffect(portOrUrl, opts))
}

/**
 * Sends `POST /v1/abort` (`{"abort_all": true}` or `{"request_id": "..."}`) to a loopback
 * Psionic sidecar with a short HTTP timeout (`1.5s` default).
 * Pre-SYB-06 legacy binaries returning `404` / `405` / `501` yield `outcome: "unsupported"`.
 */
export const abortSidecarRequestsEffect = Effect.fn(
  "HttpSidecarSupervisor.abortSidecarRequests"
)(function* (params: {
  readonly portOrUrl: number | string
  readonly fetchFn?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly requestId?: string | undefined
}): Effect.fn.Return<SidecarAbortResult> {
  const rootUrl = normalizeSidecarRootUrl(params.portOrUrl)
  if (!rootUrl) {
    return {
      outcome: "skipped",
      abortedRequests: 0,
      inFlightRequests: null,
      draining: false,
      residency: null
    }
  }
  const fetchFn = params.fetchFn ?? fetch
  const timeoutMs = Math.max(25, params.timeoutMs ?? DEFAULT_SIDECAR_ABORT_TIMEOUT_MS)
  const payload = params.requestId
    ? { request_id: params.requestId }
    : { abort_all: true }

  const controller = new AbortController()
  const attemptOpt = yield* Effect.tryPromise({
    try: async (): Promise<SidecarAbortResult> => {
      const res = await fetchFn(`${rootUrl}/v1/abort`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json"
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      })
      if (res.status >= 400 && res.status < 500) {
        await res.body?.cancel().catch(() => {})
        return {
          outcome: "unsupported",
          abortedRequests: 0,
          inFlightRequests: null,
          draining: false,
          residency: null
        }
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        return {
          outcome: "unreachable",
          abortedRequests: 0,
          inFlightRequests: null,
          draining: false,
          residency: null
        }
      }
      const rawBody: unknown = await res.json().catch(() => ({}))
      const rec =
        typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
          ? (rawBody as Record<string, unknown>)
          : {}
      const abortedRequests =
        typeof rec["aborted"] === "number" && Number.isFinite(rec["aborted"]) && rec["aborted"] >= 0
          ? Math.trunc(rec["aborted"])
          : 0
      const inFlight = extractSidecarInFlightRequests(rec)
      const draining = rec["draining"] === true
      const residency = extractSidecarResidencyTelemetry(rec)
      const speaksAbortProtocol =
        inFlight !== undefined ||
        typeof rec["draining"] === "boolean" ||
        typeof rec["aborted"] === "number"
      const outcome: SidecarAbortOutcome =
        inFlight === 0 || !speaksAbortProtocol ? "drained" : "draining"
      return {
        outcome,
        abortedRequests,
        inFlightRequests: inFlight ?? (speaksAbortProtocol ? null : 0),
        draining,
        residency
      }
    },
    catch: (err) => {
      const isAborted =
        controller.signal.aborted ||
        (err instanceof Error && (err.name === "AbortError" || /abort|timed?\s*out/i.test(err.message)))
      return isAborted ? ("timeout" as const) : ("unreachable" as const)
    }
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        controller.abort()
      })
    ),
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.catch((kind) =>
      Effect.succeed(
        Option.some<SidecarAbortResult>({
          outcome: kind === "timeout" ? "timeout_or_error" : "unreachable",
          abortedRequests: 0,
          inFlightRequests: null,
          draining: false,
          residency: null
        })
      )
    )
  )

  return Option.getOrElse(attemptOpt, (): SidecarAbortResult => ({
    outcome: "timeout_or_error",
    abortedRequests: 0,
    inFlightRequests: null,
    draining: false,
    residency: null
  }))
})

export function abortSidecarRequests(params: {
  readonly portOrUrl: number | string
  readonly fetchFn?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly requestId?: string | undefined
}): Promise<SidecarAbortResult> {
  return sidecarSharedRuntime.runPromise(abortSidecarRequestsEffect(params))
}

/**
 * Executes the 4-step SYB-06 (`#14881`) graceful sidecar drain & shutdown protocol:
 *   1. `POST /v1/abort` (`{"abort_all": true}`, default `1.5s` timeout); if `404` / unreachable, skip drain.
 *   2. Poll `GET /health` until `in_flight_requests === 0` (or socket closes / PIDs exit), bounded by `drainTimeoutMs` (`10s` default).
 *   3. Send `SIGTERM` and wait up to `sigtermTimeoutMs` (`5s` default) for clean process exit.
 *   4. Escalate to `SIGKILL` strictly as final fallback if the process remains wedged past `sigtermTimeoutMs`.
 */
export const gracefulStopSidecarEffect = Effect.fn(
  "HttpSidecarSupervisor.gracefulStopSidecar"
)(function* (opts: GracefulStopSidecarOptions): Effect.fn.Return<GracefulStopSidecarResult> {
  const startedAt = yield* Clock.currentTimeMillis
  const name = opts.name ?? "HTTP sidecar"
  const fetchFn = opts.fetchFn ?? fetch
  const platform = opts.platform ?? process.platform
  const abortTimeoutMs = Math.max(25, opts.abortTimeoutMs ?? DEFAULT_SIDECAR_ABORT_TIMEOUT_MS)
  const drainTimeoutMs = Math.max(0, opts.drainTimeoutMs ?? DEFAULT_SIDECAR_DRAIN_TIMEOUT_MS)
  const drainPollMs = Math.max(10, opts.drainPollMs ?? DEFAULT_SIDECAR_DRAIN_POLL_MS)
  const sigtermTimeoutMs = Math.max(25, opts.sigtermTimeoutMs ?? DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS)
  const sigkillWaitMs = Math.max(0, opts.sigkillWaitMs ?? 500)
  const rootUrl = normalizeSidecarRootUrl(opts.baseUrl ?? opts.port ?? null)
  const pids = (opts.pids ?? []).filter((pid) => Number.isInteger(pid) && pid > 1)
  const aliveFn = opts.isPidAlive ?? isProcessAlive
  const sendSig =
    opts.sendSignal ??
    ((pid: number, signal: "SIGTERM" | "SIGKILL") => {
      if (signal === "SIGTERM" && platform === "win32") {
        process.kill(pid)
      } else {
        process.kill(pid, signal)
      }
    })
  const waitSlice =
    opts.waitPidSliceEffect ?? ((ms: number) => Effect.sleep(Duration.millis(Math.max(1, ms))))

  let abortOutcome: SidecarAbortOutcome = "skipped"
  let abortedRequests = 0
  let drained = false
  let drainTimedOut = false
  let drainElapsedMs = 0
  let lastInFlightRequests: number | null = null
  let residency: SidecarResidencyTelemetry | null = null

  // Step 1: POST /v1/abort {"abort_all": true}
  if (rootUrl && !opts.skipAbortDrain) {
    const abortRes = yield* abortSidecarRequestsEffect({
      portOrUrl: rootUrl,
      fetchFn,
      timeoutMs: abortTimeoutMs,
      requestId: opts.requestId
    })
    abortOutcome = abortRes.outcome
    abortedRequests = abortRes.abortedRequests
    lastInFlightRequests = abortRes.inFlightRequests
    residency = mergeSidecarResidencyTelemetry(residency, abortRes.residency)
    if (abortRes.residency) {
      opts.onResidencyTelemetry?.(abortRes.residency)
    }

    const shouldPollHealthDrain =
      abortOutcome === "draining" || (abortOutcome === "timeout_or_error" && pids.length > 0)

    if (abortOutcome === "drained") {
      drained = true
    } else if (shouldPollHealthDrain && drainTimeoutMs > 0) {
      // Step 2: Poll GET /health until in_flight_requests === 0 (or socket closes / PIDs exit)
      const drainStartedAt = yield* Clock.currentTimeMillis
      const drainDeadline = drainStartedAt + drainTimeoutMs
      while (true) {
        const now = yield* Clock.currentTimeMillis
        const remainingDrainMs = drainDeadline - now
        if (remainingDrainMs <= 0) {
          drainTimedOut = true
          break
        }
        if (pids.length > 0 && !pids.some(aliveFn)) {
          drained = true
          lastInFlightRequests = 0
          break
        }

        type DrainHealthPollOutcome =
          | { readonly kind: "ok"; readonly body: unknown }
          | { readonly kind: "not_found" }
          | { readonly kind: "http_busy" }
          | { readonly kind: "socket_closed" }

        const probeTimeout = Math.max(1, Math.min(1_000, remainingDrainMs))
        const healthController = new AbortController()
        const pollOpt = yield* Effect.tryPromise({
          try: async (): Promise<DrainHealthPollOutcome> => {
            const res = await fetchFn(`${rootUrl}/health`, {
              method: "GET",
              headers: { accept: "application/json" },
              signal: healthController.signal
            })
            if (res.status === 404) {
              await res.body?.cancel().catch(() => {})
              return { kind: "not_found" }
            }
            if (!res.ok) {
              await res.body?.cancel().catch(() => {})
              return { kind: "http_busy" }
            }
            const body: unknown = await res.json().catch(() => ({}))
            return { kind: "ok", body }
          },
          catch: (err) => {
            const isAborted =
              healthController.signal.aborted ||
              (err instanceof Error &&
                (err.name === "AbortError" || /abort|timed?\s*out/i.test(err.message)))
            return isAborted ? ("timeout" as const) : ("closed" as const)
          }
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              healthController.abort()
            })
          ),
          Effect.timeoutOption(Duration.millis(probeTimeout)),
          Effect.catch((kind) =>
            Effect.succeed(
              Option.some<DrainHealthPollOutcome>(
                kind === "closed" ? { kind: "socket_closed" } : { kind: "http_busy" }
              )
            )
          )
        )

        const poll: DrainHealthPollOutcome = Option.getOrElse(
          pollOpt,
          (): DrainHealthPollOutcome => ({ kind: "http_busy" })
        )
        if (poll.kind === "socket_closed" || poll.kind === "not_found") {
          drained = true
          lastInFlightRequests = 0
          break
        }
        if (poll.kind === "ok") {
          const tel = extractSidecarResidencyTelemetry(poll.body)
          if (tel) {
            residency = mergeSidecarResidencyTelemetry(residency, tel)
            opts.onResidencyTelemetry?.(tel)
          }
          const inFlight = extractSidecarInFlightRequests(poll.body)
          if (inFlight !== undefined) {
            lastInFlightRequests = inFlight
          }
          const rec =
            typeof poll.body === "object" && poll.body !== null && !Array.isArray(poll.body)
              ? (poll.body as Record<string, unknown>)
              : {}
          if (
            inFlight === 0 ||
            (inFlight === undefined && rec["draining"] !== true && rec["busy"] !== true)
          ) {
            drained = true
            lastInFlightRequests = 0
            break
          }
        }

        const afterPoll = yield* Clock.currentTimeMillis
        const sleepBudget = drainDeadline - afterPoll
        if (sleepBudget <= 0) {
          drainTimedOut = true
          break
        }
        yield* Effect.sleep(Duration.millis(Math.min(drainPollMs, sleepBudget)))
      }
      const drainEndedAt = yield* Clock.currentTimeMillis
      drainElapsedMs = Math.max(0, drainEndedAt - drainStartedAt)
    } else if (shouldPollHealthDrain) {
      drainTimedOut = true
    }
  }

  // Step 3: Send SIGTERM and wait up to sigtermTimeoutMs for clean process exit
  let sigtermSent = false
  let sigkillSent = false
  const liveForTerm = pids.filter(aliveFn)
  if (liveForTerm.length > 0) {
    for (const pid of liveForTerm) {
      yield* Effect.try({
        try: () => {
          sendSig(pid, "SIGTERM")
          sigtermSent = true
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
    }

    if (opts.wakeAcceptOnSigterm && rootUrl) {
      const wakeCtrl = new AbortController()
      yield* Effect.tryPromise({
        try: () =>
          fetchFn(`${rootUrl}/health`, {
            method: "GET",
            signal: wakeCtrl.signal
          }),
        catch: () => undefined
      }).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            wakeCtrl.abort()
          })
        ),
        Effect.timeoutOption(Duration.millis(150)),
        Effect.catch(() => Effect.void)
      )
    }

    const sigtermStartedAt = yield* Clock.currentTimeMillis
    const sigtermDeadline = sigtermStartedAt + sigtermTimeoutMs
    while (true) {
      const anyAlive = pids.some(aliveFn)
      const portServing =
        !anyAlive && opts.isPortStillServingEffect
          ? yield* opts.isPortStillServingEffect()
          : false
      if (!anyAlive && !portServing) {
        break
      }
      const now = yield* Clock.currentTimeMillis
      const remaining = sigtermDeadline - now
      if (remaining <= 0) {
        break
      }
      yield* waitSlice(Math.min(50, remaining))
    }

    // Step 4: Escalate to SIGKILL strictly as final fallback if still wedged after SIGTERM timeout
    const liveForKill = pids.filter(aliveFn)
    if (liveForKill.length > 0) {
      for (const pid of liveForKill) {
        yield* Effect.try({
          try: () => {
            sendSig(pid, "SIGKILL")
            sigkillSent = true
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
      }

      if (sigkillSent && sigkillWaitMs > 0) {
        const killStartedAt = yield* Clock.currentTimeMillis
        const killDeadline = killStartedAt + sigkillWaitMs
        while (true) {
          const anyAlive = pids.some(aliveFn)
          const portServing =
            !anyAlive && opts.isPortStillServingEffect
              ? yield* opts.isPortStillServingEffect()
              : false
          if (!anyAlive && !portServing) {
            break
          }
          const now = yield* Clock.currentTimeMillis
          const remaining = killDeadline - now
          if (remaining <= 0) {
            break
          }
          yield* waitSlice(Math.min(50, remaining))
        }
      }
    }
  }

  const endedAt = yield* Clock.currentTimeMillis
  return {
    abortOutcome,
    abortedRequests,
    drained,
    drainTimedOut,
    drainElapsedMs,
    sigtermSent,
    sigkillSent,
    totalElapsedMs: Math.max(0, endedAt - startedAt),
    lastInFlightRequests,
    residency
  }
})

export function gracefulStopSidecar(
  opts: GracefulStopSidecarOptions
): Promise<GracefulStopSidecarResult> {
  return sidecarSharedRuntime.runPromise(gracefulStopSidecarEffect(opts))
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
