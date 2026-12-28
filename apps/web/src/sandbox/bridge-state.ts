/**
 * Configuration constants, secret scrubbing, runtime singletons, and core HTTP/exec
 * helpers for the standalone Linux Sandbox Bridge (`src/sandbox/bridge-server.ts`).
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import { execFile } from "node:child_process"
import { randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import type http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Data, Duration, Effect, Option, Redacted } from "effect"
import { FetchHttpClient } from "effect/http"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import { loadSandboxBridgeConfig } from "./bridgeConfig.ts"
import { executeSandboxHttpRequestEffect, sandboxRuntime } from "./sandbox-runtime.ts"
import type { ConnectedDesktopSummary } from "@openagentsinc/shared/workspace-manifest.ts"
import type {
  AuthProbeCache,
  CgroupMemorySnapshot,
  LiveSandboxWorker,
  PassiveStreamClient
} from "./bridge-types.ts"
import { createSandboxCloudSyncClient } from "./cloud-sync-client.ts"
import { createPreviewManager } from "./preview-manager.ts"
import { SessionIsolationManager } from "./session-isolation.ts"

const BRIDGE_CFG = loadSandboxBridgeConfig(process.env)

export const PORT = BRIDGE_CFG.port
export const HOST = BRIDGE_CFG.host
export const RUNNING_AS_LINUX_ROOT =
  process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0
export const PREVIEW_CHROME_UID = RUNNING_AS_LINUX_ROOT
  ? Math.max(1, Option.getOrElse(BRIDGE_CFG.previewUid, () => 1000))
  : undefined
export const PREVIEW_CHROME_GID = RUNNING_AS_LINUX_ROOT
  ? Math.max(1, Option.getOrElse(BRIDGE_CFG.previewGid, () => PREVIEW_CHROME_UID ?? 1000))
  : undefined
export const previewManager = createPreviewManager({
  blockedPorts: [PORT],
  source: "cloud_sandbox",
  allowLoopbackOnly: true,
  chromeUid: PREVIEW_CHROME_UID,
  chromeGid: PREVIEW_CHROME_GID
})
export const TOKEN = Option.match(BRIDGE_CFG.bridgeToken, {
  onNone: () => "",
  onSome: (r) => Redacted.value(r)
})
export const CLOUD_SYNC_URL = Option.getOrElse(BRIDGE_CFG.cloudSyncUrl, () => "")
export const CLOUD_SYNC_TOKEN = Option.match(BRIDGE_CFG.cloudSyncToken, {
  onNone: () => "",
  onSome: (r) => Redacted.value(r)
})
export const CONVEX_URL = CLOUD_SYNC_URL
export const CONVEX_DEPLOY_KEY = CLOUD_SYNC_TOKEN
export const cloudSyncBridge =
  CLOUD_SYNC_URL.length > 0 && CLOUD_SYNC_TOKEN.length > 0
    ? createSandboxCloudSyncClient({
        baseUrl: CLOUD_SYNC_URL,
        adminKey: CLOUD_SYNC_TOKEN
      })
    : null
export const convexBridge = cloudSyncBridge
// Scrub sensitive control-plane secrets from `process.env` immediately after reading
// so no child process or diagnostic dump inside the container can inherit them.
for (const secretKey of [
  "OA_SANDBOX_BRIDGE_TOKEN",
  "OA_CLOUD_SYNC_TOKEN",
  "OA_SYNC_INTERNAL_SECRET",
  "CONVEX_DEPLOY_KEY",
  "OA_CONVEX_DEPLOY_KEY",
  "OA_CONVEX_INTERNAL_SECRET",
  "OA_GEMINI_DECISIONS_KEY",
  "OA_WORKOS_API_KEY",
  "WORKOS_API_KEY"
]) {
  delete process.env[secretKey]
}

export const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url))
export const RAW_WORKER_BIN = BRIDGE_CFG.rawWorkerBin
const CUSTOM_WORKER_BIN =
  RAW_WORKER_BIN.length > 0 && fs.existsSync(RAW_WORKER_BIN) ? RAW_WORKER_BIN : null

const resolveOpenCodeWorkerCliPath = (): string | null => {
  const explicit = Option.getOrElse(BRIDGE_CFG.opencodeWorkerCli, () => "")
  if (explicit.length > 0 && fs.existsSync(explicit)) return explicit
  for (const candidate of [
    path.resolve(BRIDGE_DIR, "opencode-worker-cli.mjs"),
    path.resolve(BRIDGE_DIR, "opencode-worker-cli.ts")
  ]) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

export const OPENCODE_WORKER_CLI = resolveOpenCodeWorkerCliPath()
export const WORKER_BIN = CUSTOM_WORKER_BIN ?? OPENCODE_WORKER_CLI ?? "psionic-engine"
export const ACTIVE_WORKER_ENGINE: "opencode" | "oa-worker" =
  CUSTOM_WORKER_BIN === null && OPENCODE_WORKER_CLI !== null ? "opencode" : "oa-worker"
export const WORKSPACE_ROOT = path.resolve(
  Option.getOrElse(BRIDGE_CFG.workspaceRoot, () => process.cwd())
)
export const sessionIsolation = new SessionIsolationManager({
  workspaceRoot: WORKSPACE_ROOT,
  ...(Option.isSome(BRIDGE_CFG.homesRoot) ? { homesRoot: BRIDGE_CFG.homesRoot.value } : {}),
  ...(Option.isSome(BRIDGE_CFG.tmpRoot) ? { tmpRoot: BRIDGE_CFG.tmpRoot.value } : {}),
  ...(Option.isSome(BRIDGE_CFG.metaRoot) ? { metaRoot: BRIDGE_CFG.metaRoot.value } : {}),
  ...(Option.isSome(BRIDGE_CFG.uidBase) ? { uidBase: BRIDGE_CFG.uidBase.value } : {}),
  ...(Option.isSome(BRIDGE_CFG.uidCount) ? { uidCount: BRIDGE_CFG.uidCount.value } : {})
})
export const REPO_CACHE_ROOT = path.resolve(BRIDGE_CFG.repoCacheRoot)
export const MAX_IDLE_SESSION_DIRS = BRIDGE_CFG.maxIdleSessionDirs
export const MEMORY_PRESSURE_PCT = BRIDGE_CFG.memoryPressurePct
export const PRE_HYDRATE_MEMORY_PCT = Math.max(45, MEMORY_PRESSURE_PCT - 8)
export const CACHE_REFRESH_TTL_MS = BRIDGE_CFG.cacheRefreshTtlMs
export const DESKTOP_HOSTS_CACHE_TTL_MS = BRIDGE_CFG.desktopHostsCacheTtlMs
export const DEFAULT_CALLBACK_URL = BRIDGE_CFG.defaultCallbackUrl
export const MAX_HISTORY_ENTRIES = 4000
export const PERSIST_DEBOUNCE_MS = 250
export const PERSIST_DELTA_CHECKPOINT_MS = BRIDGE_CFG.persistDeltaCheckpointMs
export const PERSIST_DELTA_CHECKPOINT_BYTES = BRIDGE_CFG.persistDeltaCheckpointBytes
export const PERSIST_MAX_RETRIES = 20
export const CHECKPOINT_DEBOUNCE_MS = BRIDGE_CFG.checkpointDebounceMs
export const RECOVERY_INITIAL_DELAY_MS = BRIDGE_CFG.recoveryInitialDelayMs
// Cap individual NDJSON stream responses below Vercel's 300s timeout so silently
// frozen serverless callers can never pin Cloud Run concurrency slots for 3600s.
export const MAX_STREAM_DURATION_MS = BRIDGE_CFG.maxStreamDurationMs
// Cap simultaneous heavy git-clone hydrations so launching 4-8 chats at once queues
// smoothly without spiking CPU or Cloud Run in-memory tmpfs usage.
export const MAX_CONCURRENT_HYDRATIONS = BRIDGE_CFG.maxConcurrentHydrations
export const IDLE_WORKER_TTL_MS = BRIDGE_CFG.idleWorkerTtlMs

export const isAllowedCallbackUrl = (raw: string): boolean => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 512) return false
  try {
    const parsed = new URL(trimmed)
    if (!parsed.pathname.endsWith("/api/internal/sandbox/events")) return false
    if (parsed.protocol === "https:") return true
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

export const makeTurnId = (): string => `trn_${randomBytes(16).toString("hex")}`
export const BRIDGE_BOOT_ID = randomBytes(4).toString("hex")

export const asString = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
export const asNumber = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
export const asBool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback)

export const shortModelName = (raw: string): string | undefined => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  return trimmed.includes("/") ? trimmed.slice(trimmed.indexOf("/") + 1) : trimmed
}

export const workers = new Map<string, LiveSandboxWorker>()
export const workersByDesktopSecret = new Map<string, LiveSandboxWorker>()
export const passiveStreams = new Map<string, Set<PassiveStreamClient>>()
export const inflightHydration = new Map<string, Promise<ReadonlyArray<string>>>()
export const inflightCacheRefresh = new Map<string, Promise<void>>()
export const cacheRefreshedAt = new Map<string, number>()
export const desktopHostsCache = new Map<
  string,
  { readonly hosts: ReadonlyArray<ConnectedDesktopSummary>; readonly fetchedAtMs: number }
>()

let shuttingDownServer = false
export const isShuttingDownServer = (): boolean => shuttingDownServer
export const markShuttingDownServer = (): boolean => {
  if (shuttingDownServer) return false
  shuttingDownServer = true
  return true
}

export const bridgeLogInfo = (message: string): void => {
  sandboxRuntime.runSync(Effect.logInfo(message))
}

export const bridgeLogWarning = (message: string): void => {
  sandboxRuntime.runSync(Effect.logWarning(message))
}

export const bridgeLogError = (message: string): void => {
  sandboxRuntime.runSync(Effect.logError(message))
}

export const bridgeLogDebug = (message: string): void => {
  sandboxRuntime.runSync(Effect.logDebug(message))
}

export const sleepBridgeEffect = (ms: number): Effect.Effect<void> =>
  Effect.sleep(Duration.millis(Math.max(0, ms)))

export class BridgeTransportError extends Data.TaggedError("BridgeTransportError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const fetchBridgeWithTimeoutEffect = (
  url: string,
  init: Omit<RequestInit, "signal">,
  timeoutMs: number
): Effect.Effect<Response, BridgeTransportError> =>
  executeSandboxHttpRequestEffect(url, init, timeoutMs).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError(
      (err) =>
        new BridgeTransportError({
          message: err.message,
          cause: err.cause
        })
    )
  )

export const runPeriodicBridgeEffect = <R = never>(
  intervalMs: number,
  task: Effect.Effect<void, never, R>
): Effect.Effect<void, never, R> =>
  Effect.sleep(Duration.millis(Math.max(1, intervalMs))).pipe(
    Effect.andThen(task.pipe(Effect.ignore)),
    Effect.forever
  )

export const runBridgeStreamLifecycleEffect = (opts: {
  readonly pingIntervalMs: number
  readonly maxDurationMs: number
  readonly onPing: () => boolean
  readonly onMaxDuration: () => void
}): Effect.Effect<void> => {
  const pingLoop = Effect.sleep(Duration.millis(Math.max(1, opts.pingIntervalMs))).pipe(
    Effect.flatMap(() => Effect.sync(() => opts.onPing())),
    Effect.repeat({ while: (keepGoing) => keepGoing }),
    Effect.asVoid
  )
  const maxLife = Effect.sleep(Duration.millis(Math.max(1, opts.maxDurationMs))).pipe(
    Effect.andThen(Effect.sync(() => opts.onMaxDuration()))
  )
  return Effect.raceFirst(pingLoop, maxLife)
}

export const runExecEffect = (
  cmd: string,
  args: ReadonlyArray<string>,
  opts: {
    readonly cwd?: string
    readonly timeoutMs?: number
    readonly env?: NodeJS.ProcessEnv
    readonly uid?: number | undefined
    readonly gid?: number | undefined
  } = {}
): Effect.Effect<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }> =>
  Effect.callback<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }>(
    (resume) => {
      let settled = false
      const child = execFile(
        cmd,
        [...args],
        {
          cwd: opts.cwd,
          timeout: opts.timeoutMs ?? 60_000,
          maxBuffer: 2 * 1024 * 1024,
          env:
            opts.env ??
            buildSanitizedChildEnv(process.env, { GIT_TERMINAL_PROMPT: "0", SSH_CONNECTION: "1" }),
          ...(opts.uid !== undefined ? { uid: opts.uid } : {}),
          ...(opts.gid !== undefined ? { gid: opts.gid } : {})
        },
        (err, stdout, stderr) => {
          if (settled) return
          settled = true
          resume(
            Effect.succeed({
              ok: err === null,
              stdout: String(stdout ?? ""),
              stderr: String(stderr ?? (err?.message ?? ""))
            })
          )
        }
      )
      return Effect.sync(() => {
        if (settled) return
        settled = true
        try {
          child.kill("SIGTERM")
        } catch (err) {
          recordNonFatalError("bridge-state", err, "runExec.kill")
        }
      })
    }
  )

export const runExec = (
  cmd: string,
  args: ReadonlyArray<string>,
  opts: {
    readonly cwd?: string
    readonly timeoutMs?: number
    readonly env?: NodeJS.ProcessEnv
    readonly uid?: number | undefined
    readonly gid?: number | undefined
  } = {}
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }> =>
  sandboxRuntime.runPromise(runExecEffect(cmd, args, opts))

let authCache: AuthProbeCache | null = null

export const probeWorkerAuthEffect = (): Effect.Effect<AuthProbeCache> =>
  Effect.suspend(() => {
    const now = Date.now()
    if (authCache && now - authCache.checkedAt < 60_000) {
      return Effect.succeed(authCache)
    }
    return Effect.callback<AuthProbeCache>((resume) => {
      let settled = false
      const done = (result: AuthProbeCache) => {
        if (settled) return
        settled = true
        authCache = result
        resume(Effect.succeed(result))
      }
      const cliPath = OPENCODE_WORKER_CLI
      const authBin =
        ACTIVE_WORKER_ENGINE === "opencode" && cliPath !== null ? process.execPath : WORKER_BIN
      const authArgs: ReadonlyArray<string> =
        ACTIVE_WORKER_ENGINE === "opencode" && cliPath !== null
          ? cliPath.endsWith(".ts")
            ? ["--experimental-strip-types", cliPath, "--auth"]
            : [cliPath, "--auth"]
          : ["--auth"]
      const child = execFile(
        authBin,
        authArgs,
        {
          timeout: 10_000,
          maxBuffer: 256 * 1024,
          env: buildSanitizedChildEnv(process.env, { SSH_CONNECTION: "1" })
        },
        (err, stdout, stderr) => {
          if (err) {
            done({
              ok: false,
              source: "error",
              label: (stderr || err.message || "worker --auth failed").trim().slice(0, 240),
              checkedAt: Date.now()
            })
            return
          }
          try {
            const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>
            done({
              ok: parsed["ready"] === true,
              source: typeof parsed["source"] === "string" ? parsed["source"] : "remote_sandbox",
              label:
                typeof parsed["label"] === "string" && parsed["label"].length > 0
                  ? `Cloud Sandbox · ${parsed["label"]}`
                  : "Cloud Sandbox",
              checkedAt: Date.now()
            })
          } catch (parseErr) {
            recordNonFatalError("bridge-state", parseErr, "probeWorkerAuth.parse")
            done({
              ok: false,
              source: "parse_error",
              label: stdout.trim().slice(0, 240) || "Invalid --auth output",
              checkedAt: Date.now()
            })
          }
        }
      )
      return Effect.sync(() => {
        if (settled) return
        settled = true
        try {
          child.kill("SIGTERM")
        } catch (err) {
          recordNonFatalError("bridge-state", err, "probeWorkerAuth.kill")
        }
      })
    })
  })

export const probeWorkerAuth = (): Promise<AuthProbeCache> =>
  sandboxRuntime.runPromise(probeWorkerAuthEffect())

let toolchainCache: Record<string, string> | null = null

export const probeToolchain = async (): Promise<Record<string, string>> => {
  if (toolchainCache) return toolchainCache
  const bins = ["cc", "c++", "gcc", "g++", "clang", "make", "coax", "pnpm"] as const
  const entries = await Promise.all(
    bins.map(async (bin) => {
      const res = await runExec("which", [bin], { timeoutMs: 2_000 })
      return [bin, res.ok ? res.stdout.trim() : ""] as const
    })
  )
  toolchainCache = Object.fromEntries(entries)
  return toolchainCache
}

const readCgroupNumber = (filePath: string): number | null => {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim()
    if (!raw || raw === "max") return null
    const val = Number(raw)
    return Number.isFinite(val) && val > 0 ? val : null
  } catch {
    return null
  }
}

export const readCgroupMemory = (): CgroupMemorySnapshot | null => {
  // Linux cgroup v2 (Cloud Run gen2 & modern kernels)
  let used = readCgroupNumber("/sys/fs/cgroup/memory.current")
  let limit = readCgroupNumber("/sys/fs/cgroup/memory.max")
  // Fallback to cgroup v1 (Cloud Run gen1)
  if (used === null || limit === null) {
    used = readCgroupNumber("/sys/fs/cgroup/memory/memory.usage_in_bytes")
    limit = readCgroupNumber("/sys/fs/cgroup/memory/memory.limit_in_bytes")
  }
  // Ignore unconfigured host-level sentinel limits (> 1 TiB)
  if (used === null || limit === null || limit > 1024 * 1024 * 1024 * 1024) {
    return null
  }
  const pct = Math.round((used / limit) * 1000) / 10
  return {
    usedBytes: used,
    limitBytes: limit,
    usedMb: Math.round(used / (1024 * 1024)),
    limitMb: Math.round(limit / (1024 * 1024)),
    pct
  }
}

export const canUseCloudSyncForAccount = (accountId: string): boolean =>
  cloudSyncBridge !== null && accountId.trim().startsWith("acct_")

export const canUseConvexForAccount = canUseCloudSyncForAccount

export const isBridgePersisting = (live: LiveSandboxWorker): boolean =>
  live.accountId.length > 0 &&
  (canUseCloudSyncForAccount(live.accountId) || live.callbackUrl.length > 0)

export const isLoopbackAddress = (addr: string | undefined): boolean =>
  addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1"

export const findWorkerByDesktopSecret = (candidate: string): LiveSandboxWorker | null => {
  if (candidate.length === 0) return null
  const got = Buffer.from(candidate)
  for (const [secret, live] of workersByDesktopSecret) {
    const exp = Buffer.from(secret)
    if (got.length === exp.length && timingSafeEqual(got, exp)) {
      return live
    }
  }
  return null
}

export const resolveControlPlaneOrigin = (callbackUrl: string): string => {
  for (const candidate of [
    callbackUrl,
    DEFAULT_CALLBACK_URL,
    process.env["OA_CONTROL_PLANE_ORIGIN"] || ""
  ]) {
    const trimmed = candidate.trim()
    if (!trimmed) continue
    try {
      return new URL(trimmed).origin
    } catch (err) {
      recordNonFatalError("bridge-state", err, "resolveControlPlaneOrigin")
    }
  }
  return "https://openagents.com"
}

export const checkAuth = (req: http.IncomingMessage): boolean => {
  if (TOKEN.length === 0) return true
  const custom = req.headers["x-oa-sandbox-token"]
  const customVal = typeof custom === "string" ? custom.trim() : ""
  const authHeader = req.headers.authorization ?? ""
  const bearerVal = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
  const candidate = customVal.length > 0 ? customVal : bearerVal
  if (candidate.length === 0) return false
  const got = Buffer.from(candidate)
  const expected = Buffer.from(TOKEN)
  return got.length === expected.length && timingSafeEqual(got, expected)
}

export const readBodyEffect = (
  req: http.IncomingMessage
): Effect.Effect<Record<string, unknown>, BridgeTransportError> =>
  Effect.callback<Record<string, unknown>, BridgeTransportError>((resume) => {
    let raw = ""
    let settled = false
    const cleanup = () => {
      req.off("data", onData)
      req.off("end", onEnd)
      req.off("error", onError)
    }
    const done = (effect: Effect.Effect<Record<string, unknown>, BridgeTransportError>) => {
      if (settled) return
      settled = true
      cleanup()
      resume(effect)
    }
    const onData = (chunk: string) => {
      raw += chunk
      if (raw.length > 8 * 1024 * 1024) {
        done(Effect.fail(new BridgeTransportError({ message: "Request body too large" })))
      }
    }
    const onEnd = () => {
      if (raw.trim().length === 0) {
        done(Effect.succeed({}))
        return
      }
      try {
        const parsed = JSON.parse(raw) as unknown
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          done(Effect.fail(new BridgeTransportError({ message: "Expected JSON object" })))
        } else {
          done(Effect.succeed(parsed as Record<string, unknown>))
        }
      } catch (err) {
        done(
          Effect.fail(
            new BridgeTransportError({
              message: err instanceof Error ? err.message : String(err),
              cause: err
            })
          )
        )
      }
    }
    const onError = (err: Error) =>
      done(Effect.fail(new BridgeTransportError({ message: err.message, cause: err })))
    req.setEncoding("utf8")
    req.on("data", onData)
    req.on("end", onEnd)
    req.on("error", onError)
    return Effect.sync(cleanup)
  })

export const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
  sandboxRuntime.runPromise(readBodyEffect(req))

export const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
  if (res.writableEnded || res.destroyed) return
  if (res.headersSent) {
    try {
      res.end()
    } catch (endErr) {
      recordNonFatalError("bridge-state", endErr, "sendJson.end")
      try {
        res.destroy()
      } catch (destroyErr) {
        recordNonFatalError("bridge-state", destroyErr, "sendJson.destroy")
      }
    }
    return
  }
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload)
  })
  res.end(payload)
}

export const removeClient = (live: LiveSandboxWorker, client: http.ServerResponse) => {
  live.clients.delete(client)
  if (live.primaryClient === client) {
    live.primaryClient = null
  }
}

export const broadcastLine = (live: LiveSandboxWorker, line: string) => {
  const framed = line.endsWith("\n") ? line : `${line}\n`
  for (const client of Array.from(live.clients)) {
    if (client.writableEnded || client.destroyed) {
      removeClient(live, client)
      continue
    }
    try {
      client.write(framed)
    } catch {
      removeClient(live, client)
    }
  }
}

export const readHeaderAccountId = (incoming: http.IncomingMessage): string => {
  const raw = incoming.headers["x-oa-account-id"]
  return typeof raw === "string" ? raw.trim() : ""
}

export const assertSessionAccountAccess = async (
  incoming: http.IncomingMessage,
  sid: string,
  opts?: { readonly bodyAccountId?: string | undefined; readonly requireAccountWhenBound?: boolean | undefined }
): Promise<{ readonly ok: boolean; readonly accountId: string; readonly error?: string }> => {
  const headerAcct = readHeaderAccountId(incoming)
  const bodyAcct = (opts?.bodyAccountId ?? "").trim()
  if (headerAcct.length > 0 && bodyAcct.length > 0 && headerAcct !== bodyAcct) {
    return { ok: false, accountId: "", error: "Account header/body mismatch" }
  }
  const candidate = headerAcct || bodyAcct

  // Check persisted/isolated owner metadata
  const isoCheck = await sessionIsolation.checkAccountAccess(sid, candidate, {
    requireAccountWhenBound: opts?.requireAccountWhenBound
  })
  if (!isoCheck.ok) {
    return { ok: false, accountId: "", error: "Session belongs to a different account" }
  }

  // Check live worker owner
  const liveOwner = workers.get(sid)?.accountId ?? ""
  if (liveOwner.length > 0) {
    if (candidate.length === 0 && opts?.requireAccountWhenBound) {
      return { ok: false, accountId: "", error: "Account identity is required for bound session" }
    }
    if (candidate.length > 0 && liveOwner !== candidate) {
      return { ok: false, accountId: "", error: "Session belongs to a different account" }
    }
  }

  // Check any active passive stream viewers on this sessionId
  const passiveSet = passiveStreams.get(sid)
  if (passiveSet && passiveSet.size > 0) {
    for (const viewer of passiveSet) {
      if (viewer.accountId.length === 0) continue
      if (candidate.length === 0 && opts?.requireAccountWhenBound) {
        return { ok: false, accountId: "", error: "Account identity is required for bound session" }
      }
      if (candidate.length > 0 && viewer.accountId !== candidate) {
        return { ok: false, accountId: "", error: "Session belongs to a different account" }
      }
    }
  }

  return { ok: true, accountId: candidate }
}
