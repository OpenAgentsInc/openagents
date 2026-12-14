// Firm reason: 6 (Electron desktop main-process supervisor for native openagents-host local/Pylon inference gateway & <5ms LOCAL MESH-preemption loopback proxy #OO-03).
import { spawn, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import { once } from "node:events"
import fs from "node:fs"
import fsp from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { buffer as streamBuffer } from "node:stream/consumers"
import * as timersPromises from "node:timers/promises"
import { promisify } from "node:util"
import { isProcessAlive, RemoteQwen4Client } from "@openagentsinc/agent"
import {
  DEFAULT_HOST_INFER_GATEWAY_PORT,
  HOST_INFER_GATEWAY_SCHEMA_ID
} from "@openagentsinc/shared/agent-q-routing.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { getDesktopProcessEnv } from "../desktopEnvConfig.ts"
import {
  DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT,
  type DesktopHostGatewayPylonTelemetry
} from "./desktopHostSwarmSync.ts"
import { DEFAULT_QWEN4_LOCAL_PORT } from "./qwen4-local.ts"

export const DEFAULT_HOST_INFER_PORT = DEFAULT_HOST_INFER_GATEWAY_PORT

export interface ResolveHostDaemonBinaryOptions {
  readonly resourcesPath?: string | undefined
  readonly isPackaged?: boolean | undefined
  readonly repoRoot?: string | null | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
}

export function resolveHostDaemonBinaryPath(
  opts: ResolveHostDaemonBinaryOptions = {}
): string | null {
  const env = getDesktopProcessEnv(opts.env)
  if (env["OPENAGENTS_HOST_DISABLE"] === "1") {
    return null
  }
  const hasNonEmptyFile = (targetPath: string): boolean => {
    try {
      const st = fs.statSync(targetPath)
      return st.isFile() && st.size > 0
    } catch (err) {
      recordNonFatalError("hostInferLocal", err, `stat-candidate:${targetPath}`)
      return false
    }
  }
  const explicit = env["OPENAGENTS_HOST_BIN"]?.trim()
  if (explicit) {
    return hasNonEmptyFile(explicit) ? explicit : null
  }

  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const targetDir = `${platform}-${arch}`
  const binName = platform === "win32" ? "openagents-host.exe" : "openagents-host"

  const candidates: string[] = []
  if (opts.resourcesPath) {
    candidates.push(
      path.join(opts.resourcesPath, "psionic", binName),
      path.join(opts.resourcesPath, "psionic", targetDir, binName)
    )
  }
  if (!opts.isPackaged && opts.repoRoot) {
    candidates.push(
      path.join(opts.repoRoot, "apps", "desktop", "resources", "psionic", targetDir, binName),
      path.join(opts.repoRoot, "apps", "daemon", "build", binName)
    )
  }
  if (!opts.isPackaged || opts.homeDir) {
    const home = opts.homeDir ?? env["HOME"]?.trim() ?? os.homedir()
    if (home) {
      candidates.push(path.join(home, ".openagents", "bin", binName))
    }
  }

  for (const candidate of candidates) {
    if (hasNonEmptyFile(candidate)) {
      return candidate
    }
  }
  return null
}

export interface BuildHostInferSpawnArgsOptions {
  readonly inferPort: number
  readonly upstreamPort: number
  readonly portFilePath: string
  readonly localKvReservePct?: number | undefined
  readonly earnEnabled?: boolean | undefined
  readonly paused?: boolean | undefined
  readonly onlyOnAc?: boolean | undefined
}

const clampReservePct = (raw: number | undefined): number => {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT
  }
  return Math.max(10, Math.min(80, Math.round(raw)))
}

export function buildHostInferSpawnArgs(opts: BuildHostInferSpawnArgsOptions): string[] {
  const reservePct = clampReservePct(opts.localKvReservePct)
  const args: string[] = [
    "serve",
    "--no-relay",
    "--infer-enable",
    "--infer-test-loopback",
    "--infer-port",
    String(opts.inferPort),
    "--infer-upstream-port",
    String(opts.upstreamPort),
    "--infer-port-file",
    opts.portFilePath,
    "--local-kv-reserve-pct",
    String(reservePct)
  ]
  if (opts.earnEnabled) {
    args.push("--pylon-earn")
  }
  if (opts.paused) {
    args.push("--pylon-paused")
  }
  args.push(opts.onlyOnAc === false ? "--allow-on-battery" : "--only-on-ac")
  return args
}

export function parseHostInferInfoToGatewayTelemetry(
  info: Record<string, unknown>
): DesktopHostGatewayPylonTelemetry {
  const rawTiers =
    typeof info["activeTierCounts"] === "object" && info["activeTierCounts"] !== null
      ? (info["activeTierCounts"] as Record<string, unknown>)
      : undefined
  const models = Array.isArray(info["models"])
    ? (info["models"] as ReadonlyArray<Record<string, unknown>>)
    : []
  const firstModel = models[0]
  const rawTps =
    typeof firstModel?.["measuredTokPerSec"] === "number"
      ? firstModel["measuredTokPerSec"]
      : typeof info["measuredTokPerSec"] === "number"
        ? info["measuredTokPerSec"]
        : undefined
  return {
    earnEnabled:
      typeof info["pylonEarnEnabled"] === "boolean"
        ? info["pylonEarnEnabled"]
        : typeof info["earnEnabled"] === "boolean"
          ? info["earnEnabled"]
          : undefined,
    paused:
      typeof info["pylonPaused"] === "boolean"
        ? info["pylonPaused"]
        : typeof info["paused"] === "boolean"
          ? info["paused"]
          : undefined,
    onlyOnAc: typeof info["onlyOnAc"] === "boolean" ? info["onlyOnAc"] : undefined,
    onAcPower: typeof info["onAcPower"] === "boolean" ? info["onAcPower"] : undefined,
    localKvReservePct:
      typeof info["localKvReservePct"] === "number" ? info["localKvReservePct"] : undefined,
    oaciReady: typeof info["oaciReady"] === "boolean" ? info["oaciReady"] : undefined,
    queueDepth: typeof info["queueDepth"] === "number" ? info["queueDepth"] : undefined,
    activeTierCounts: rawTiers
      ? {
          local: typeof rawTiers["local"] === "number" ? rawTiers["local"] : 0,
          trusted: typeof rawTiers["trusted"] === "number" ? rawTiers["trusted"] : 0,
          mesh: typeof rawTiers["mesh"] === "number" ? rawTiers["mesh"] : 0
        }
      : undefined,
    ...(typeof rawTps === "number" && Number.isFinite(rawTps) && rawTps > 0
      ? { measuredTokPerSec: rawTps }
      : {})
  }
}

export interface HostInferPylonControlPatch {
  readonly earnEnabled?: boolean | undefined
  readonly paused?: boolean | undefined
  readonly onlyOnAc?: boolean | undefined
  readonly simulatedAcPower?: boolean | null | undefined
  readonly localKvReservePct?: number | undefined
}

export interface HostInferLocalSupervisorOptions extends ResolveHostDaemonBinaryOptions {
  readonly defaultPort?: number | undefined
  readonly getUpstreamPort?: (() => number | null | undefined) | undefined
  readonly getEarnEnabled?: (() => boolean) | undefined
  readonly getPaused?: (() => boolean) | undefined
  readonly getOnlyOnAc?: (() => boolean) | undefined
  readonly getLocalKvReservePct?: (() => number) | undefined
  readonly fetchFn?: typeof fetch | undefined
  readonly bootTimeoutMs?: number | undefined
  readonly pollIntervalMs?: number | undefined
  readonly stopTimeoutMs?: number | undefined
  readonly logInfo?: ((msg: string) => void) | undefined
  readonly logWarn?: ((msg: string) => void) | undefined
  readonly spawnCommand?:
    | { readonly command: string; readonly prefixArgs?: readonly string[] | undefined }
    | undefined
}

async function findFreeLoopbackPort(preferredPort: number): Promise<number> {
  const tryListen = async (port: number): Promise<number | null> => {
    const srv = net.createServer()
    srv.unref()
    try {
      srv.listen(port, "127.0.0.1")
      await once(srv, "listening")
      const addr = srv.address()
      const bound = typeof addr === "object" && addr ? addr.port : port
      await promisify(srv.close.bind(srv))()
      return bound
    } catch {
      return null
    }
  }

  if (preferredPort > 0) {
    const exact = await tryListen(preferredPort)
    if (exact !== null) return exact
  }
  const ephemeral = await tryListen(0)
  if (ephemeral !== null) return ephemeral
  throw new Error("Unable to allocate loopback port for openagents-host")
}

function readRawRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return streamBuffer(req)
}

export class HostInferLocalSupervisor {
  private readonly opts: HostInferLocalSupervisorOptions
  private readonly defaultPort: number
  private readonly fetchFn: typeof fetch
  private readonly remoteClient: RemoteQwen4Client
  private child: ChildProcess | null = null
  private activeGatewayOrigin: string | null = null
  private activeUpstreamPort: number | null = null
  private localProxyServer: http.Server | null = null
  private localProxyOrigin: string | null = null
  private latestGatewayTelemetry: DesktopHostGatewayPylonTelemetry | null = null
  private lastTelemetryPollAtMs = 0
  private telemetryRefreshInFlight: Promise<DesktopHostGatewayPylonTelemetry | null> | null = null
  private startInFlight: Promise<string> | null = null
  private lifecycleGen = 0

  constructor(opts: HostInferLocalSupervisorOptions = {}) {
    this.opts = opts
    this.defaultPort = opts.defaultPort ?? DEFAULT_HOST_INFER_PORT
    this.fetchFn = opts.fetchFn ?? globalThis.fetch
    this.remoteClient = new RemoteQwen4Client({
      stateDir: null,
      fetchImpl: this.fetchFn,
      devicePubkey: crypto.randomBytes(32).toString("hex"),
      deviceLabel: "local-desktop"
    })
  }

  resolveBinaryPath(): string | null {
    return resolveHostDaemonBinaryPath(this.opts)
  }

  private getPortFilePath(): string {
    const homeDir = this.opts.homeDir ?? os.homedir()
    return path.join(homeDir, ".openagents", "run", "openagents-host.port")
  }

  private getLogFilePath(): string {
    const homeDir = this.opts.homeDir ?? os.homedir()
    return path.join(homeDir, ".openagents", "logs", "openagents-host.log")
  }

  private hasLiveChild(): boolean {
    const proc = this.child
    if (!proc) return false
    if (proc.exitCode !== null || proc.signalCode !== null) return false
    return typeof proc.pid === "number" && proc.pid > 0 ? isProcessAlive(proc.pid) : true
  }

  getGatewayOrigin(): string | null {
    return this.activeGatewayOrigin
  }

  getLocalProxyBaseUrl(): string | null {
    return this.localProxyOrigin ? `${this.localProxyOrigin}/v1` : null
  }

  getLatestGatewayTelemetry(): DesktopHostGatewayPylonTelemetry | null {
    if (
      this.activeGatewayOrigin &&
      !this.telemetryRefreshInFlight &&
      Date.now() - this.lastTelemetryPollAtMs > 5_000
    ) {
      void this.refreshTelemetry().catch((err) => {
        recordNonFatalError("hostInferLocal", err, "bg-telemetry-refresh")
      })
    }
    return this.latestGatewayTelemetry
  }

  async refreshTelemetry(timeoutMs = 2_000): Promise<DesktopHostGatewayPylonTelemetry | null> {
    const origin = this.activeGatewayOrigin
    if (!origin) return null
    if (this.telemetryRefreshInFlight) return this.telemetryRefreshInFlight

    const task = (async (): Promise<DesktopHostGatewayPylonTelemetry | null> => {
      try {
        const info = await this.probeInferInfo(origin, timeoutMs)
        if (!info) return this.latestGatewayTelemetry
        const parsed = parseHostInferInfoToGatewayTelemetry(info)
        this.latestGatewayTelemetry = parsed
        this.lastTelemetryPollAtMs = Date.now()
        return parsed
      } finally {
        this.telemetryRefreshInFlight = null
      }
    })()

    this.telemetryRefreshInFlight = task
    return task
  }

  private async probeInferInfo(
    origin: string,
    timeoutMs = 1_500
  ): Promise<Record<string, unknown> | null> {
    try {
      const res = await this.fetchFn(`${origin}/v1/infer/info`, {
        method: "GET",
        signal: AbortSignal.timeout(Math.max(150, timeoutMs))
      })
      if (!res.ok) return null
      const body = (await res.json()) as unknown
      if (!body || typeof body !== "object" || Array.isArray(body)) return null
      const rec = body as Record<string, unknown>
      if (
        rec["schema"] === HOST_INFER_GATEWAY_SCHEMA_ID ||
        rec["protocolVersion"] === 1 ||
        rec["ok"] === true
      ) {
        return rec
      }
      return null
    } catch {
      return null
    }
  }

  private async ensureLocalSigningProxy(): Promise<string> {
    if (this.localProxyServer && this.localProxyOrigin) {
      return this.localProxyOrigin
    }

    const server = http.createServer(async (req, res) => {
      const gatewayOrigin = this.activeGatewayOrigin
      if (!gatewayOrigin) {
        res.writeHead(503, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "openagents-host gateway is not running" }))
        return
      }

      try {
        const method = (req.method ?? "GET").toUpperCase()
        const rawUrl = req.url ?? "/"
        const cleanPath = rawUrl.split("?")[0] || "/"

        if (method === "GET" && cleanPath === "/health") {
          const info = await this.probeInferInfo(gatewayOrigin, 2_000)
          if (info) {
            this.latestGatewayTelemetry = parseHostInferInfoToGatewayTelemetry(info)
            this.lastTelemetryPollAtMs = Date.now()
            res.writeHead(200, { "content-type": "application/json" })
            res.end(JSON.stringify({ ok: true, status: "ok", gateway: info }))
          } else {
            res.writeHead(503, { "content-type": "application/json" })
            res.end(JSON.stringify({ ok: false, status: "unavailable" }))
          }
          return
        }

        const gatewayPath =
          cleanPath === "/props"
            ? "/v1/infer/props"
            : cleanPath === "/qualify"
              ? "/v1/infer/qualify"
              : cleanPath

        const rawBody =
          method === "GET" || method === "HEAD" ? Buffer.alloc(0) : await readRawRequestBody(req)
        const bodyText = rawBody.toString("utf8")

        const abortController = new AbortController()
        const onClientClose = () => {
          if (!res.writableEnded) {
            abortController.abort()
          }
        }
        req.once("close", onClientClose)

        try {
          const grant = await this.remoteClient.ensureInferGrant(gatewayOrigin, { scope: "local" })
          const sessionKeyHeader = req.headers["x-oa-session-key"]
          const sessionCacheKey =
            typeof sessionKeyHeader === "string" && sessionKeyHeader.trim().length > 0
              ? sessionKeyHeader.trim()
              : undefined
          const signed = await this.remoteClient.signedFetch(
            gatewayOrigin,
            method,
            gatewayPath,
            bodyText,
            {
              scope: "local",
              sessionCacheKey,
              signal: abortController.signal
            }
          )

          // Note: `openagents-host` enforces non-spoofable `X-Psionic-Request-Tier: local` upstream
          // when authenticated with a `scope: "local"` loopback grant (`grant.hostId`); we also
          // expose the resolved tier header on the local proxy response for diagnostics/tests.
          const outHeaders: Record<string, string> = {
            "x-psionic-request-tier": "local",
            "x-oa-host-id": grant.hostId
          }
          signed.response.headers.forEach((value, key) => {
            const lower = key.toLowerCase()
            if (lower === "transfer-encoding" || lower === "content-length") return
            outHeaders[key] = value
          })
          res.writeHead(signed.response.status, outHeaders)

          if (!signed.response.body) {
            res.end()
            return
          }

          const reader = signed.response.body.getReader()
          try {
            while (true) {
              const { value, done } = await reader.read()
              if (done) break
              if (value && value.byteLength > 0) {
                if (!res.write(Buffer.from(value))) {
                  await once(res, "drain")
                }
              }
            }
            res.end()
          } catch (streamErr) {
            await reader.cancel().catch((cancelErr) => {
              recordNonFatalError("hostInferLocal", cancelErr, "proxy-stream-cancel")
            })
            if (!res.headersSent) {
              res.writeHead(502, { "content-type": "application/json" })
            }
            res.end()
            if (!abortController.signal.aborted) {
              recordNonFatalError("hostInferLocal", streamErr, "proxy-stream")
            }
          }
        } finally {
          req.off("close", onClientClose)
        }
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(502, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : String(err)
            })
          )
        } else {
          res.end()
        }
      }
    })

    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    server.unref()
    const addr = server.address()
    const port = typeof addr === "object" && addr ? addr.port : 0
    const origin = `http://127.0.0.1:${port}`
    this.localProxyServer = server
    this.localProxyOrigin = origin
    return origin
  }

  async ensureRunning(opts?: { readonly upstreamPort?: number | undefined }): Promise<string> {
    const desiredUpstream =
      opts?.upstreamPort ?? this.opts.getUpstreamPort?.() ?? DEFAULT_QWEN4_LOCAL_PORT

    if (
      this.activeGatewayOrigin &&
      this.hasLiveChild() &&
      this.activeUpstreamPort === desiredUpstream
    ) {
      await this.ensureLocalSigningProxy()
      return this.activeGatewayOrigin
    }

    if (this.startInFlight) {
      return await this.startInFlight
    }

    const task = this.spawnAndWait(desiredUpstream).finally(() => {
      if (this.startInFlight === task) {
        this.startInFlight = null
      }
    })
    this.startInFlight = task
    return await task
  }

  private async spawnAndWait(upstreamPort: number): Promise<string> {
    const bootGen = this.lifecycleGen

    if (this.child !== null) {
      await this.stopChildProcess()
    }

    const binaryPath = this.opts.spawnCommand ? null : this.resolveBinaryPath()
    if (!this.opts.spawnCommand && !binaryPath) {
      throw new Error(
        "openagents-host sidecar binary not found (expected resources/psionic/openagents-host, OPENAGENTS_HOST_BIN, or ~/.openagents/bin/openagents-host)."
      )
    }

    const inferPort = await findFreeLoopbackPort(this.defaultPort)
    if (this.lifecycleGen !== bootGen) {
      throw new Error("openagents-host startup cancelled by stop().")
    }

    const portFilePath = this.getPortFilePath()
    const logFilePath = this.getLogFilePath()
    await fsp.mkdir(path.dirname(portFilePath), { recursive: true })
    await fsp.mkdir(path.dirname(logFilePath), { recursive: true })
    await fsp.rm(portFilePath, { force: true }).catch((err) => {
      recordNonFatalError("hostInferLocal", err, "rm-stale-port-file")
    })

    const spawnArgs = buildHostInferSpawnArgs({
      inferPort,
      upstreamPort,
      portFilePath,
      localKvReservePct:
        this.opts.getLocalKvReservePct?.() ?? DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT,
      earnEnabled: this.opts.getEarnEnabled?.() ?? false,
      paused: this.opts.getPaused?.() ?? false,
      onlyOnAc: this.opts.getOnlyOnAc?.() ?? true
    })

    const command = this.opts.spawnCommand ? this.opts.spawnCommand.command : binaryPath!
    const fullArgs = [...(this.opts.spawnCommand?.prefixArgs ?? []), ...spawnArgs]
    const baseEnv = getDesktopProcessEnv(this.opts.env)
    const homeDir = this.opts.homeDir ?? baseEnv["HOME"] ?? os.homedir()

    const logHandle = await fsp.open(logFilePath, "a")
    let proc: ChildProcess
    try {
      proc = spawn(command, fullArgs, {
        env: {
          ...baseEnv,
          HOME: homeDir,
          CODER_HOME: baseEnv["CODER_HOME"] ?? homeDir,
          CODER_USAGE_KEYCHAIN: "0",
          NO_OPEN_BROWSER: "1",
          SSH_CONNECTION: "1"
        },
        stdio: ["ignore", logHandle.fd, logHandle.fd]
      })
    } finally {
      await logHandle.close().catch((err) => {
        recordNonFatalError("hostInferLocal", err, "close-log-handle")
      })
    }

    this.child = proc
    proc.once("exit", () => {
      if (this.child === proc) {
        this.child = null
        this.activeGatewayOrigin = null
        this.activeUpstreamPort = null
      }
    })

    this.opts.logInfo?.(
      `Spawned openagents-host gateway on 127.0.0.1:${inferPort} -> upstream :${upstreamPort} (pid=${proc.pid ?? -1})`
    )

    const bootTimeoutMs = this.opts.bootTimeoutMs ?? 20_000
    const pollIntervalMs = Math.max(40, this.opts.pollIntervalMs ?? 150)
    const deadline = Date.now() + bootTimeoutMs
    let resolvedPort = inferPort

    while (Date.now() < deadline) {
      if (this.lifecycleGen !== bootGen) {
        await this.stopChildProcess()
        throw new Error("openagents-host startup cancelled by stop().")
      }
      if (proc.exitCode !== null || proc.signalCode !== null) {
        throw new Error(
          `openagents-host exited prematurely during startup (code=${String(proc.exitCode)}, signal=${String(proc.signalCode)})`
        )
      }

      try {
        const rawPortText = (await fsp.readFile(portFilePath, "utf8")).trim()
        const parsedPort = Number.parseInt(rawPortText.split(/\s+/)[0] ?? "", 10)
        if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
          resolvedPort = parsedPort
        }
      } catch (err) {
        recordNonFatalError("hostInferLocal", err, "read-port-file")
      }

      const candidateOrigin = `http://127.0.0.1:${resolvedPort}`
      const info = await this.probeInferInfo(candidateOrigin, 1_200)
      if (info) {
        this.activeGatewayOrigin = candidateOrigin
        this.activeUpstreamPort = upstreamPort
        this.latestGatewayTelemetry = parseHostInferInfoToGatewayTelemetry(info)
        this.lastTelemetryPollAtMs = Date.now()
        this.remoteClient.invalidateGrant(candidateOrigin)
        await this.ensureLocalSigningProxy()
        return candidateOrigin
      }

      await timersPromises.setTimeout(pollIntervalMs)
    }

    await this.stopChildProcess()
    throw new Error(
      `Timed out after ${bootTimeoutMs}ms waiting for openagents-host GET /v1/infer/info on 127.0.0.1:${resolvedPort}`
    )
  }

  async controlPylon(patch: HostInferPylonControlPatch): Promise<DesktopHostGatewayPylonTelemetry> {
    const origin = this.activeGatewayOrigin ?? (await this.ensureRunning())
    const info = await this.remoteClient.controlRemotePylon(origin, patch)
    const telemetry = parseHostInferInfoToGatewayTelemetry(info)
    this.latestGatewayTelemetry = telemetry
    this.lastTelemetryPollAtMs = Date.now()
    return telemetry
  }

  private async stopChildProcess(): Promise<void> {
    const proc = this.child
    this.child = null
    this.activeGatewayOrigin = null
    this.activeUpstreamPort = null
    if (!proc) return

    if (proc.exitCode === null && proc.signalCode === null) {
      const stopTimeoutMs = Math.max(250, this.opts.stopTimeoutMs ?? 3_500)
      const exitPromise = once(proc, "exit")
      try {
        proc.kill("SIGTERM")
      } catch (err) {
        recordNonFatalError("hostInferLocal", err, "sigterm-child")
      }
      if (proc.exitCode === null && proc.signalCode === null) {
        const timedOut = await Promise.race([
          exitPromise.then(() => false, () => false),
          timersPromises.setTimeout(stopTimeoutMs, true, { ref: false })
        ])
        if (timedOut && proc.exitCode === null && proc.signalCode === null) {
          try {
            proc.kill("SIGKILL")
          } catch (err) {
            recordNonFatalError("hostInferLocal", err, "sigkill-child")
          }
        }
      }
    }

    await fsp.rm(this.getPortFilePath(), { force: true }).catch((err) => {
      recordNonFatalError("hostInferLocal", err, "rm-port-file-on-stop")
    })
  }

  async stop(): Promise<void> {
    this.lifecycleGen += 1
    const proxy = this.localProxyServer
    this.localProxyServer = null
    this.localProxyOrigin = null
    this.latestGatewayTelemetry = null
    this.lastTelemetryPollAtMs = 0

    await Promise.allSettled([
      this.stopChildProcess(),
      proxy ? promisify(proxy.close.bind(proxy))() : Promise.resolve()
    ])
  }

  async dispose(): Promise<void> {
    await this.stop()
  }
}
