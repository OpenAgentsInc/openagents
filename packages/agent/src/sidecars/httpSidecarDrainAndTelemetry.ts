// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFile as nodeExecFile } from "node:child_process"
import fsp from "node:fs/promises"
import net from "node:net"
import path from "node:path"
import { promisify } from "node:util"
import { Clock, Duration, Effect, Layer, ManagedRuntime, Option } from "effect"
import { SidecarPortUnavailableError } from "./sidecarErrors.ts"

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
    const st = await fsp.stat(binaryPath)
    if (!st.isFile()) return undefined
    cacheKey = `${binaryPath}:${st.mtimeMs}:${st.size}`
  } catch (statErr) {
    void statErr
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

export function argsAlreadyIncludeParentPid(args: ReadonlyArray<string>): boolean {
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

export const sidecarSharedRuntime = ManagedRuntime.make(Layer.empty)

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
