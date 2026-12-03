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
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import type { ConnectedDesktopSummary } from "@openagentsinc/shared/workspace-manifest.ts"
import type {
  AuthProbeCache,
  CgroupMemorySnapshot,
  LiveSandboxWorker,
  PassiveStreamClient
} from "./bridge-types.ts"
import { createSandboxConvexClient } from "./convex-client.ts"
import { createPreviewManager } from "./preview-manager.ts"
import { HostPtyManager } from "./pty-manager.ts"
import { SessionIsolationManager } from "./session-isolation.ts"

export const PORT = Number(process.env["PORT"] ?? process.env["OA_SANDBOX_BRIDGE_PORT"] ?? "8787")
export const HOST = process.env["OA_SANDBOX_BRIDGE_HOST"] ?? "0.0.0.0"
export const RUNNING_AS_LINUX_ROOT =
  process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0
export const PREVIEW_CHROME_UID = RUNNING_AS_LINUX_ROOT
  ? Math.max(1, Number(process.env["OA_PREVIEW_UID"] ?? "1000"))
  : undefined
export const PREVIEW_CHROME_GID = RUNNING_AS_LINUX_ROOT
  ? Math.max(1, Number(process.env["OA_PREVIEW_GID"] ?? String(PREVIEW_CHROME_UID ?? 1000)))
  : undefined
export const previewManager = createPreviewManager({
  blockedPorts: [PORT],
  source: "cloud_sandbox",
  allowLoopbackOnly: true,
  chromeUid: PREVIEW_CHROME_UID,
  chromeGid: PREVIEW_CHROME_GID
})
export const TOKEN = (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
export const CONVEX_URL = (process.env["CONVEX_URL"] ?? process.env["OA_CONVEX_URL"] ?? "")
  .trim()
  .replace(/\/+$/, "")
export const CONVEX_DEPLOY_KEY = (process.env["CONVEX_DEPLOY_KEY"] ?? "").trim()
export const convexBridge =
  CONVEX_URL.length > 0 && CONVEX_DEPLOY_KEY.length > 0
    ? createSandboxConvexClient({
        convexUrl: CONVEX_URL,
        adminKey: CONVEX_DEPLOY_KEY
      })
    : null
// Scrub sensitive control-plane secrets from `process.env` immediately after reading
// so no child process or diagnostic dump inside the container can inherit them.
for (const secretKey of [
  "OA_SANDBOX_BRIDGE_TOKEN",
  "CONVEX_DEPLOY_KEY",
  "OA_CONVEX_DEPLOY_KEY",
  "OA_CONVEX_INTERNAL_SECRET",
  "OA_GEMINI_DECISIONS_KEY",
  "OA_WORKOS_API_KEY",
  "WORKOS_API_KEY"
]) {
  delete process.env[secretKey]
}

export const RAW_WORKER_BIN = (process.env["OA_WORKER_BIN"] ?? "").trim()
export const WORKER_BIN = RAW_WORKER_BIN || "/usr/local/bin/oa-worker"
export const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const EXPLICIT_WORKER_ENGINE = (process.env["OA_SANDBOX_WORKER_ENGINE"] ?? "").trim().toLowerCase()
const CUSTOM_WORKER_BIN_OVERRIDE =
  RAW_WORKER_BIN.length > 0 &&
  RAW_WORKER_BIN !== "/usr/local/bin/oa-worker" &&
  EXPLICIT_WORKER_ENGINE.length === 0
const LEGACY_OA_WORKER_REQUESTED =
  process.env["OA_LEGACY_OA_WORKER"] === "1" ||
  EXPLICIT_WORKER_ENGINE === "oa-worker" ||
  CUSTOM_WORKER_BIN_OVERRIDE

const resolveOpenCodeWorkerCliPath = (): string | null => {
  const explicit = (process.env["OA_OPENCODE_WORKER_CLI"] ?? "").trim()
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
export const ACTIVE_WORKER_ENGINE: "opencode" | "oa-worker" =
  !LEGACY_OA_WORKER_REQUESTED && OPENCODE_WORKER_CLI !== null ? "opencode" : "oa-worker"
export const WORKSPACE_ROOT = path.resolve(process.env["OA_SANDBOX_WORKSPACE"] || process.cwd())
export const sessionIsolation = new SessionIsolationManager({
  workspaceRoot: WORKSPACE_ROOT,
  ...(process.env["OA_SANDBOX_HOMES_ROOT"] ? { homesRoot: process.env["OA_SANDBOX_HOMES_ROOT"] } : {}),
  ...(process.env["OA_SANDBOX_TMP_ROOT"] ? { tmpRoot: process.env["OA_SANDBOX_TMP_ROOT"] } : {}),
  ...(process.env["OA_SANDBOX_META_ROOT"] ? { metaRoot: process.env["OA_SANDBOX_META_ROOT"] } : {}),
  ...(process.env["OA_SANDBOX_UID_BASE"] ? { uidBase: Number(process.env["OA_SANDBOX_UID_BASE"]) } : {}),
  ...(process.env["OA_SANDBOX_UID_COUNT"] ? { uidCount: Number(process.env["OA_SANDBOX_UID_COUNT"]) } : {})
})
export const REPO_CACHE_ROOT = path.resolve(process.env["OA_SANDBOX_REPO_CACHE"] || "/workspace-cache")
export const MAX_IDLE_SESSION_DIRS = Math.max(2, Number(process.env["OA_MAX_SESSION_DIRS"] ?? "6"))
export const MEMORY_PRESSURE_PCT = Math.min(
  92,
  Math.max(50, Number(process.env["OA_MEMORY_PRESSURE_PCT"] ?? "78"))
)
export const PRE_HYDRATE_MEMORY_PCT = Math.max(45, MEMORY_PRESSURE_PCT - 8)
export const CACHE_REFRESH_TTL_MS = Math.max(
  10_000,
  Number(process.env["OA_REPO_CACHE_REFRESH_MS"] ?? "60000")
)
export const DESKTOP_HOSTS_CACHE_TTL_MS = Math.max(
  5_000,
  Number(process.env["OA_DESKTOP_HOSTS_CACHE_MS"] ?? "30000")
)
export const DEFAULT_CALLBACK_URL = (process.env["OA_CONTROL_PLANE_EVENTS_URL"] ?? "").trim()
export const MAX_HISTORY_ENTRIES = 4000
export const PERSIST_DEBOUNCE_MS = 250
export const PERSIST_DELTA_CHECKPOINT_MS = Math.max(
  250,
  Number(process.env["OA_PERSIST_DELTA_CHECKPOINT_MS"] ?? "4000")
)
export const PERSIST_DELTA_CHECKPOINT_BYTES = Math.max(
  256,
  Number(process.env["OA_PERSIST_DELTA_CHECKPOINT_BYTES"] ?? "8192")
)
export const PERSIST_MAX_RETRIES = 20
export const CHECKPOINT_DEBOUNCE_MS = Math.max(
  200,
  Number(process.env["OA_CHECKPOINT_DEBOUNCE_MS"] ?? "12000")
)
export const RECOVERY_INITIAL_DELAY_MS = Math.max(
  50,
  Number(process.env["OA_RECOVERY_DELAY_MS"] ?? "1000")
)
// Cap individual NDJSON stream responses below Vercel's 300s timeout so silently
// frozen serverless callers can never pin Cloud Run concurrency slots for 3600s.
export const MAX_STREAM_DURATION_MS = Math.max(
  500,
  Number(process.env["OA_MAX_STREAM_MS"] ?? String(4 * 60_000))
)
// Cap simultaneous heavy git-clone hydrations so launching 4-8 chats at once queues
// smoothly without spiking CPU or Cloud Run in-memory tmpfs usage.
export const MAX_CONCURRENT_HYDRATIONS = Math.max(
  1,
  Number(process.env["OA_MAX_CONCURRENT_HYDRATIONS"] ?? "3")
)
export const IDLE_WORKER_TTL_MS = Math.max(
  60_000,
  Number(process.env["OA_IDLE_WORKER_TTL_MS"] ?? String(30 * 60_000))
)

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

export const sandboxPtyManager = new HostPtyManager({
  plane: "cloud_sandbox"
})

let shuttingDownServer = false
export const isShuttingDownServer = (): boolean => shuttingDownServer
export const markShuttingDownServer = (): boolean => {
  if (shuttingDownServer) return false
  shuttingDownServer = true
  return true
}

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
  new Promise((resolve) => {
    execFile(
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
        resolve({
          ok: err === null,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? (err?.message ?? ""))
        })
      }
    )
  })

let authCache: AuthProbeCache | null = null

export const probeWorkerAuth = (): Promise<AuthProbeCache> =>
  new Promise((resolve) => {
    const now = Date.now()
    if (authCache && now - authCache.checkedAt < 60_000) {
      resolve(authCache)
      return
    }
    execFile(
      WORKER_BIN,
      ["--auth"],
      {
        timeout: 10_000,
        maxBuffer: 256 * 1024,
        env: buildSanitizedChildEnv(process.env, { SSH_CONNECTION: "1" })
      },
      (err, stdout, stderr) => {
        if (err) {
          const miss: AuthProbeCache = {
            ok: false,
            source: "error",
            label: (stderr || err.message || "oa-worker --auth failed").trim().slice(0, 240),
            checkedAt: Date.now()
          }
          authCache = miss
          resolve(miss)
          return
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>
          const hit: AuthProbeCache = {
            ok: parsed["ready"] === true,
            source: typeof parsed["source"] === "string" ? parsed["source"] : "remote_sandbox",
            label:
              typeof parsed["label"] === "string" && parsed["label"].length > 0
                ? `Cloud Sandbox · ${parsed["label"]}`
                : "Cloud Sandbox",
            checkedAt: Date.now()
          }
          authCache = hit
          resolve(hit)
        } catch {
          const bad: AuthProbeCache = {
            ok: false,
            source: "parse_error",
            label: stdout.trim().slice(0, 240) || "Invalid --auth output",
            checkedAt: Date.now()
          }
          authCache = bad
          resolve(bad)
        }
      }
    )
  })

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

export const canUseConvexForAccount = (accountId: string): boolean =>
  convexBridge !== null && accountId.trim().startsWith("acct_")

export const isBridgePersisting = (live: LiveSandboxWorker): boolean =>
  live.accountId.length > 0 && (canUseConvexForAccount(live.accountId) || live.callbackUrl.length > 0)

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
    } catch {
      // try next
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

export const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    let raw = ""
    req.setEncoding("utf8")
    req.on("data", (chunk: string) => {
      raw += chunk
      if (raw.length > 8 * 1024 * 1024) {
        reject(new Error("Request body too large"))
      }
    })
    req.on("end", () => {
      if (raw.trim().length === 0) return resolve({})
      try {
        const parsed = JSON.parse(raw) as unknown
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          reject(new Error("Expected JSON object"))
        } else {
          resolve(parsed as Record<string, unknown>)
        }
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
    req.on("error", reject)
  })

export const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
  if (res.writableEnded || res.destroyed) return
  if (res.headersSent) {
    try {
      res.end()
    } catch {
      try {
        res.destroy()
      } catch {
        // ignore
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

export const assertSessionAccountAccess = (
  incoming: http.IncomingMessage,
  sid: string,
  opts?: { readonly bodyAccountId?: string | undefined; readonly requireAccountWhenBound?: boolean | undefined }
): { readonly ok: boolean; readonly accountId: string; readonly error?: string } => {
  const headerAcct = readHeaderAccountId(incoming)
  const bodyAcct = (opts?.bodyAccountId ?? "").trim()
  if (headerAcct.length > 0 && bodyAcct.length > 0 && headerAcct !== bodyAcct) {
    return { ok: false, accountId: "", error: "Account header/body mismatch" }
  }
  const candidate = headerAcct || bodyAcct

  // Check persisted/isolated owner metadata
  const isoCheck = sessionIsolation.checkAccountAccess(sid, candidate, {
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
