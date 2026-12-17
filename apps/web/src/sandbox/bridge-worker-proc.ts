/**
 * Loopback BYO provider proxy registration, token broker client, cgroup memory
 * pressure reclamation, and `PsionicEngine` (`opencode-worker-cli`) child process
 * lifecycle management for `src/sandbox/bridge-server.ts` (Wave 4C `#14811`).
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { isProviderHarness, type ProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import { encodeStopLine } from "@openagentsinc/shared/wire-encode.ts"
import { cancelWorkspaceCheckpointTimer, sendWorkspaceCheckpoint } from "./bridge-checkpoints.ts"
import { executeSandboxHttpRequestEffect, sandboxRuntime } from "./sandbox-runtime.ts"
import {
  clearSessionGitAuth,
  ensureSessionGitSecret,
  resolveSessionCwd,
  setPreHydrateMemoryReclaimer
} from "./bridge-git-hydration.ts"
import {
  emitPhase,
  recordAndBroadcastLine,
  schedulePersistFlush
} from "./bridge-persistence.ts"
import {
  ACTIVE_WORKER_ENGINE,
  bridgeLogInfo,
  DEFAULT_CALLBACK_URL,
  isAllowedCallbackUrl,
  isBridgePersisting,
  isShuttingDownServer,
  makeTurnId,
  MEMORY_PRESSURE_PCT,
  OPENCODE_WORKER_CLI,
  passiveStreams,
  PORT,
  readCgroupMemory,
  resolveControlPlaneOrigin,
  sessionIsolation,
  shortModelName,
  TOKEN,
  WORKER_BIN,
  workers,
  workersByDesktopSecret,
  WORKSPACE_ROOT
} from "./bridge-state.ts"
import type { LiveSandboxWorker } from "./bridge-types.ts"
import type { SandboxDriverHandle } from "./provider-drivers.ts"
import {
  createLoopbackProviderProxy,
  generateProviderProxySecret,
  generateProviderTokenSecret,
  type ResolvedCredentialEntry,
  type SandboxExecutionCredential,
  type SandboxProviderExecution,
  type SandboxProviderKind
} from "./providers.ts"
import { buildSessionIsolationEnv } from "./session-isolation.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export const desktopAuthFilePath = (sessionId: string): string => {
  const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
  return path.join("/tmp", `oa-desktop-${safeId}.json`)
}

export const parseSandboxExecutionCredential = (raw: unknown): SandboxExecutionCredential | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const kind = rec["kind"]
  if (kind === "managed_credits") return { kind: "managed_credits" }
  if (kind === "api_key" && typeof rec["apiKey"] === "string" && rec["apiKey"].trim().length > 0) {
    return {
      kind: "api_key",
      apiKey: rec["apiKey"].trim(),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {}),
      ...(typeof rec["organizationId"] === "string" && rec["organizationId"].trim().length > 0
        ? { organizationId: rec["organizationId"].trim() }
        : {})
    }
  }
  if (
    kind === "setup_token" &&
    typeof rec["accessToken"] === "string" &&
    rec["accessToken"].trim().length > 0
  ) {
    return {
      kind: "setup_token",
      accessToken: rec["accessToken"].trim(),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {})
    }
  }
  if (
    kind === "oauth_subscription" &&
    typeof rec["accessToken"] === "string" &&
    rec["accessToken"].trim().length > 0
  ) {
    return {
      kind: "oauth_subscription",
      accessToken: rec["accessToken"].trim(),
      tokenType:
        typeof rec["tokenType"] === "string" && rec["tokenType"].trim().length > 0
          ? rec["tokenType"].trim()
          : "Bearer",
      ...(typeof rec["expiresAtMs"] === "number" && Number.isFinite(rec["expiresAtMs"])
        ? { expiresAtMs: rec["expiresAtMs"] }
        : {}),
      issuer: typeof rec["issuer"] === "string" ? rec["issuer"] : "",
      ...(typeof rec["resource"] === "string" && rec["resource"].trim().length > 0
        ? { resource: rec["resource"].trim() }
        : {}),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {})
    }
  }
  if (kind === "bedrock" && typeof rec["awsRegion"] === "string" && rec["awsRegion"].trim().length > 0) {
    return {
      kind: "bedrock",
      awsRegion: rec["awsRegion"].trim(),
      ...(typeof rec["bedrockApiKey"] === "string" && rec["bedrockApiKey"].trim().length > 0
        ? { bedrockApiKey: rec["bedrockApiKey"].trim() }
        : {}),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {})
    }
  }
  if (
    kind === "vertex_adc" &&
    typeof rec["gcpProject"] === "string" &&
    typeof rec["gcpLocation"] === "string"
  ) {
    return {
      kind: "vertex_adc",
      gcpProject: rec["gcpProject"].trim(),
      gcpLocation: rec["gcpLocation"].trim(),
      ...(typeof rec["accessToken"] === "string" && rec["accessToken"].trim().length > 0
        ? { accessToken: rec["accessToken"].trim() }
        : {}),
      ...(typeof rec["baseUrl"] === "string" && rec["baseUrl"].trim().length > 0
        ? { baseUrl: rec["baseUrl"].trim() }
        : {})
    }
  }
  return null
}

export const parseSandboxProviderExecution = (raw: unknown): SandboxProviderExecution | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const providerAccountId =
    typeof rec["providerAccountId"] === "string" ? rec["providerAccountId"].trim() : ""
  const providerRaw = rec["provider"]
  if (
    providerAccountId.length === 0 ||
    (providerRaw !== "anthropic" &&
      providerRaw !== "openai" &&
      providerRaw !== "google" &&
      providerRaw !== "openagents")
  ) {
    return null
  }
  const harness: ProviderHarness = isProviderHarness(rec["harness"]) ? rec["harness"] : "oa-worker"
  const credentials = parseSandboxExecutionCredential(rec["credentials"])
  if (!credentials) return null
  const authKindRaw = rec["authKind"]
  const authKind =
    authKindRaw === "oauth_subscription" ||
    authKindRaw === "api_key" ||
    authKindRaw === "setup_token" ||
    authKindRaw === "vertex_adc" ||
    authKindRaw === "local_cli_discovered" ||
    authKindRaw === "managed_credits"
      ? authKindRaw
      : "managed_credits"
  const backendRaw = rec["backend"]
  const backend =
    backendRaw === "first_party" || backendRaw === "bedrock" || backendRaw === "vertex"
      ? backendRaw
      : undefined
  return {
    providerAccountId,
    provider: providerRaw,
    harness,
    authKind,
    ...(backend !== undefined ? { backend } : {}),
    ...(typeof rec["tokenBrokerUrl"] === "string" && rec["tokenBrokerUrl"].trim().length > 0
      ? { tokenBrokerUrl: rec["tokenBrokerUrl"].trim() }
      : {}),
    ...(typeof rec["statusCallbackUrl"] === "string" && rec["statusCallbackUrl"].trim().length > 0
      ? { statusCallbackUrl: rec["statusCallbackUrl"].trim() }
      : {}),
    credentials
  }
}

export const reportProviderStatusToControlPlane = async (
  live: LiveSandboxWorker,
  payload: {
    readonly status: "connected" | "rate_limited" | "needs_reauth" | "error"
    readonly statusDetail?: string | undefined
    readonly resetAtMs?: number | undefined
    readonly clearResetAt?: boolean | undefined
    readonly clearStatusDetail?: boolean | undefined
  }
) => {
  if (
    !live.accountId ||
    !live.providerAccountId ||
    live.providerAccountId === "managed_openagents_default"
  ) {
    return
  }
  const url =
    live.providerExecution?.statusCallbackUrl ||
    `${resolveControlPlaneOrigin(live.callbackUrl)}/api/internal/sandbox/provider-status`
  try {
    await sandboxRuntime.runPromise(
      executeSandboxHttpRequestEffect(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        body: JSON.stringify({
          accountId: live.accountId,
          providerAccountId: live.providerAccountId,
          ...payload
        }),
        redirect: "error"
      })
    )
  } catch (err) { recordNonFatalError("bridge-worker-proc", err) }
}

export const fetchProviderExecutionFromControlPlane = async (params: {
  readonly sessionId: string
  readonly accountId: string
  readonly providerAccountId: string
  readonly fallbackProvider: SandboxProviderKind
  readonly tokenBrokerUrl?: string | undefined
  readonly callbackUrl?: string | undefined
  readonly forceRefresh: boolean
}): Promise<{
  readonly provider: SandboxProviderKind
  readonly authKind: SandboxProviderExecution["authKind"]
  readonly credential: SandboxExecutionCredential
  readonly expiresAtMs?: number | undefined
}> => {
  const targetUrl =
    params.tokenBrokerUrl ||
    `${resolveControlPlaneOrigin(params.callbackUrl ?? "")}/api/internal/sandbox/provider-token`
  const res = await sandboxRuntime.runPromise(
    executeSandboxHttpRequestEffect(targetUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
      },
      body: JSON.stringify({
        accountId: params.accountId,
        sessionId: params.sessionId,
        providerAccountId: params.providerAccountId,
        forceRefresh: params.forceRefresh
      }),
      redirect: "error"
    })
  )
  const text = await res.text()
  if (!res.ok) {
    throw new Error(
      `Control-plane provider token broker failed (HTTP ${res.status}): ${text.slice(0, 200)}`
    )
  }
  const data = JSON.parse(text) as Record<string, unknown>
  const providerRaw = data["provider"]
  const provider: SandboxProviderKind =
    providerRaw === "anthropic" ||
    providerRaw === "openai" ||
    providerRaw === "google" ||
    providerRaw === "openagents"
      ? providerRaw
      : params.fallbackProvider
  const rawAuthKind = data["authKind"]
  const authKind: SandboxProviderExecution["authKind"] =
    rawAuthKind === "oauth_subscription" ||
    rawAuthKind === "api_key" ||
    rawAuthKind === "setup_token" ||
    rawAuthKind === "vertex_adc" ||
    rawAuthKind === "local_cli_discovered" ||
    rawAuthKind === "managed_credits"
      ? rawAuthKind
      : "api_key"
  const expiresAtMs =
    typeof data["expiresAtMs"] === "number" && Number.isFinite(data["expiresAtMs"])
      ? data["expiresAtMs"]
      : undefined
  const parsedCred = parseSandboxExecutionCredential(data["credential"])
  if (parsedCred) {
    return {
      provider,
      authKind,
      credential: parsedCred,
      ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
    }
  }
  const token = typeof data["token"] === "string" ? data["token"].trim() : ""
  if (token.length > 0) {
    return {
      provider,
      authKind: rawAuthKind === "setup_token" ? "setup_token" : "oauth_subscription",
      credential: {
        kind: "oauth_subscription",
        accessToken: token,
        tokenType: typeof data["tokenType"] === "string" ? data["tokenType"] : "Bearer",
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        issuer: ""
      },
      ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
    }
  }
  throw new Error("Control-plane provider token broker returned empty credential payload.")
}

export const providerProxy = createLoopbackProviderProxy({
  resolveCredential: async (req): Promise<ResolvedCredentialEntry> => {
    const live = workers.get(req.sessionId)
    const fetched = await fetchProviderExecutionFromControlPlane({
      sessionId: req.sessionId,
      accountId: req.accountId,
      providerAccountId: req.providerAccountId,
      fallbackProvider: req.provider,
      ...(req.tokenBrokerUrl !== undefined ? { tokenBrokerUrl: req.tokenBrokerUrl } : {}),
      ...(live?.callbackUrl !== undefined ? { callbackUrl: live.callbackUrl } : {}),
      forceRefresh: req.forceRefresh
    })
    return {
      provider: fetched.provider,
      credential: fetched.credential,
      ...(fetched.expiresAtMs !== undefined ? { expiresAtMs: fetched.expiresAtMs } : {})
    }
  },
  onUsageLimit: async (session, limit) => {
    const live = workers.get(session.sessionId)
    if (!live) return
    live.lastRateLimited = true
    await reportProviderStatusToControlPlane(live, {
      status: "rate_limited",
      statusDetail: limit.message,
      ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {})
    })
  },
  onProviderSuccess: async (session) => {
    const live = workers.get(session.sessionId)
    if (!live || !live.lastRateLimited) return
    live.lastRateLimited = false
    await reportProviderStatusToControlPlane(live, {
      status: "connected",
      clearStatusDetail: true,
      clearResetAt: true
    })
  }
})

export const clearSessionDesktopAuth = (
  live: Pick<LiveSandboxWorker, "sessionId" | "desktopSecret" | "desktopAuthFile"> & {
    nativeDriver?: SandboxDriverHandle | null
  }
) => {
  workersByDesktopSecret.delete(live.desktopSecret)
  providerProxy.evictSession(live.sessionId)
  if (live.nativeDriver) {
    const drv = live.nativeDriver
    live.nativeDriver = null
    void drv.dispose().catch((err) => { recordNonFatalError("bridge-worker-proc", err); })
  }
  try {
    fs.rmSync(live.desktopAuthFile, { force: true })
  } catch (err) { recordNonFatalError("bridge-worker-proc", err) }
}

let reclaimingMemory = false

export const reclaimMemoryPressure = async (
  keepSessionId?: string,
  targetPct = MEMORY_PRESSURE_PCT
): Promise<void> => {
  if (reclaimingMemory || isShuttingDownServer()) return
  const initial = readCgroupMemory()
  if (!initial || initial.pct < targetPct) return
  reclaimingMemory = true
  let evictedDirs = 0
  let evictedWorkers = 0
  try {
    const keepSafe = keepSessionId
      ? keepSessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
      : ""

    // 1. Finish deleting any pending .oa-trash-* directories first so tmpfs RAM is actually freed.
    try {
      for (const entry of fs.readdirSync(WORKSPACE_ROOT, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith(".oa-trash-")) {
          await fs.promises
            .rm(path.join(WORKSPACE_ROOT, entry.name), { recursive: true, force: true })
            .catch((err) => { recordNonFatalError("bridge-worker-proc", err) })
        }
      }
    } catch (err) { recordNonFatalError("bridge-worker-proc", err) }

    let cur = readCgroupMemory()
    if (!cur || cur.pct < targetPct) return

    // 2. Evict oldest idle workspace directories that have no live worker attached.
    try {
      const activeDirs = new Set(Array.from(workers.values()).map((w) => w.cwd))
      const entries = fs
        .readdirSync(WORKSPACE_ROOT, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name !== keepSafe && !e.name.startsWith(".oa-trash-"))
        .map((e) => {
          const full = path.join(WORKSPACE_ROOT, e.name)
          const stat = fs.statSync(full)
          return { name: e.name, full, mtimeMs: stat.mtimeMs }
        })
        .filter((e) => !activeDirs.has(e.full))
        .sort((a, b) => a.mtimeMs - b.mtimeMs)

      for (const entry of entries) {
        await sessionIsolation.reapSession(entry.name, { removeWorkspace: false })
        await fs.promises.rm(entry.full, { recursive: true, force: true }).catch((err) => { recordNonFatalError("bridge-worker-proc", err) })
        evictedDirs += 1
        cur = readCgroupMemory()
        if (!cur || cur.pct < targetPct) break
      }
    } catch (err) { recordNonFatalError("bridge-worker-proc", err) }

    cur = readCgroupMemory()
    if (!cur || cur.pct < targetPct) return

    // 3. Evict oldest idle (non-running) workers + their tmpfs workspaces after checkpointing.
    const idleWorkers = Array.from(workers.values())
      .filter(
        (w) =>
          w.sessionId !== keepSessionId &&
          !w.running &&
          !w.flushing &&
          w.pendingPersist.length === 0
      )
      .sort((a, b) => a.lastActiveAt - b.lastActiveAt)

    for (const idle of idleWorkers) {
      try {
        if (idle.nativeDriver) {
          const drv = idle.nativeDriver
          idle.nativeDriver = null
          await drv.dispose().catch((err) => { recordNonFatalError("bridge-worker-proc", err); })
        }
        if (isBridgePersisting(idle) && idle.activeRepos.length > 0) {
          await sendWorkspaceCheckpoint(idle, "pre_exit").catch((err) => { recordNonFatalError("bridge-worker-proc", err); return false })
        }
        workers.delete(idle.sessionId)
        clearSessionGitAuth(idle.sessionId)
        clearSessionDesktopAuth(idle)
        const idleChild = idle.child
        idle.child = null
        if (idleChild) {
          try {
            if (!idleChild.stdin.destroyed && idleChild.stdin.writable) {
              idleChild.stdin.write(encodeStopLine(), "utf8")
            }
            idleChild.kill("SIGTERM")
          } catch (err) { recordNonFatalError("bridge-worker-proc", err) }
        }
        for (const client of Array.from(idle.clients)) {
          if (!client.writableEnded && !client.destroyed) {
            try {
              client.write(
                `${JSON.stringify({ kind: "stream_rollover", reason: "memory_pressure" })}\n`
              )
              client.end()
            } catch (err) { recordNonFatalError("bridge-worker-proc", err) }
          }
        }
        idle.clients.clear()
        idle.primaryClient = null
        await sessionIsolation.reapSession(idle.sessionId, { removeWorkspace: false })
        await fs.promises.rm(idle.cwd, { recursive: true, force: true }).catch((err) => { recordNonFatalError("bridge-worker-proc", err) })
        evictedWorkers += 1
      } catch (err) { recordNonFatalError("bridge-worker-proc", err) }
      cur = readCgroupMemory()
      if (!cur || cur.pct < targetPct) break
    }
  } finally {
    const after = readCgroupMemory()
    if (evictedDirs > 0 || evictedWorkers > 0) {
      bridgeLogInfo(
        `[bridge] memory_reclaim beforePct=${initial.pct}% (${initial.usedMb}/${initial.limitMb}MB) ` +
          `afterPct=${after ? `${after.pct}% (${after.usedMb}/${after.limitMb}MB)` : "unknown"} ` +
          `evictedDirs=${evictedDirs} evictedWorkers=${evictedWorkers}`
      )
    }
    reclaimingMemory = false
  }
}

setPreHydrateMemoryReclaimer(reclaimMemoryPressure)

export const writeWorkerLine = (live: LiveSandboxWorker, line: string) => {
  if (live.workerReady && live.child !== null) {
    if (!live.child.stdin.destroyed && live.child.stdin.writable) {
      live.child.stdin.write(line, "utf8")
    }
  } else {
    live.pendingWrites.push(line)
  }
}

export const flushPendingWrites = (live: LiveSandboxWorker) => {
  if (!live.workerReady || live.child === null) return
  while (live.pendingWrites.length > 0) {
    const next = live.pendingWrites.shift()!
    if (!live.child.stdin.destroyed && live.child.stdin.writable) {
      live.child.stdin.write(next, "utf8")
    }
  }
}

export const spawnOaWorkerChildForSession = async (opts: {
  readonly sessionId: string
  readonly cwd: string
  readonly desktopSecret: string
  readonly desktopAuthFile: string
  readonly providerProxySecret: string
  readonly provider: SandboxProviderKind
  readonly providerAccountId: string
}): Promise<ChildProcessWithoutNullStreams> => {
  const iso = await sessionIsolation.ensureSession(opts.sessionId, { cwd: opts.cwd })
  const gitSecret = ensureSessionGitSecret(opts.sessionId)
  const loopbackBaseUrl = `http://127.0.0.1:${PORT}`
  const loopbackMcpUrl = `${loopbackBaseUrl}/local/mcp`
  const loopbackGatewayUrl = `${loopbackBaseUrl}/local/gateway`
  const loopbackMemoryUrl = `${loopbackBaseUrl}/local/memory`
  const loopbackChatsUrl = `${loopbackBaseUrl}/local/chats`
  const loopbackGitCredUrl = `${loopbackBaseUrl}/local/git-credential`
  const isByoProvider =
    opts.providerAccountId.length > 0 &&
    opts.providerAccountId !== "managed_openagents_default" &&
    (opts.provider === "anthropic" || opts.provider === "openai" || opts.provider === "google")

  const envOverrides: Record<string, string | undefined> = {
    ...buildSessionIsolationEnv(iso),
    SSH_CONNECTION: "1",
    GIT_TERMINAL_PROMPT: "0",
    OA_CLOUD_SANDBOX: "1",
    OA_AGENT_CONFINE_CWD: "1",
    OA_SANDBOX_BASE_URL: loopbackBaseUrl,
    OA_SANDBOX_SESSION_SECRET: opts.desktopSecret,
    OA_GIT_CREDENTIAL_URL: loopbackGitCredUrl,
    OA_GIT_CREDENTIAL_SECRET: gitSecret,
    OA_SANDBOX_MCP_URL: loopbackMcpUrl,
    OA_SANDBOX_MCP_SECRET: opts.desktopSecret,
    OA_SANDBOX_GATEWAY_URL: loopbackGatewayUrl,
    OA_SANDBOX_GATEWAY_SECRET: opts.desktopSecret,
    OA_SANDBOX_MEMORY_URL: loopbackMemoryUrl,
    OA_SANDBOX_MEMORY_SECRET: opts.desktopSecret,
    OA_SANDBOX_CHATS_URL: loopbackChatsUrl,
    OA_SANDBOX_CHATS_SECRET: opts.desktopSecret,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "/usr/local/bin/git-credential-oa",
    OA_FULL_AUTO: "1",
    OA_AGENT_PERMISSION_MODE: process.env["OA_AGENT_PERMISSION_MODE"] || "bypass",
    ...(isByoProvider
      ? {
          OA_AGENT_BACKEND: "openrouter",
          OA_AGENT_BASE_URL: `${loopbackBaseUrl}/local/providers/${opts.provider}`,
          OPENROUTER_API_KEY: opts.providerProxySecret
        }
      : {})
  }

  const childEnv = buildSanitizedChildEnv(process.env, envOverrides, {
    stripGoogleAppCredentials: isByoProvider
  })

  const spawnIsolation = {
    ...(iso.uid !== undefined ? { uid: iso.uid } : {}),
    ...(iso.gid !== undefined ? { gid: iso.gid } : {})
  }

  if (ACTIVE_WORKER_ENGINE === "opencode" && OPENCODE_WORKER_CLI !== null) {
    const cliArgs = OPENCODE_WORKER_CLI.endsWith(".ts")
      ? ["--experimental-strip-types", OPENCODE_WORKER_CLI]
      : [OPENCODE_WORKER_CLI]
    return spawn(process.execPath, cliArgs, {
      cwd: opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnv,
      ...spawnIsolation
    })
  }

  return spawn(WORKER_BIN, [], {
    cwd: opts.cwd,
    stdio: ["pipe", "pipe", "pipe"],
    env: childEnv,
    ...spawnIsolation
  })
}

export const attachOaWorkerChildListeners = (
  live: LiveSandboxWorker,
  child: ChildProcessWithoutNullStreams
) => {
  const sessionId = live.sessionId
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk: string) => {
    if (live.child !== child) return
    live.stderrTail = (live.stderrTail + chunk).slice(-4096)
  })

  let buf = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    if (live.child !== child) return
    buf += chunk
    let nl = buf.indexOf("\n")
    while (nl !== -1) {
      const line = buf.slice(0, nl + 1)
      buf = buf.slice(nl + 1)
      let suppressBroadcast = false
      try {
        const parsed = JSON.parse(line) as { kind?: string; ticket?: number }
        if (!live.workerReady && parsed.kind === "ready") {
          live.workerReady = true
          const hadQueuedTask = live.pendingWrites.length > 0
          flushPendingWrites(live)
          if (live.running && hadQueuedTask) {
            emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
          }
        } else if (parsed.kind === "permit" && !live.gated) {
          // Zero-Nag Full Auto kill-switch (#14181): auto-approve permits immediately
          // without ever stalling the sandbox turn or prompting the operator.
          const ticket = typeof parsed.ticket === "number" ? parsed.ticket : 0
          writeWorkerLine(live, `${JSON.stringify({ op: "permit", ticket, allow: true })}\n`)
          suppressBroadcast = true
        }
      } catch (err) { recordNonFatalError("bridge-worker-proc", err) }
      if (!suppressBroadcast) {
        recordAndBroadcastLine(live, line)
      }
      nl = buf.indexOf("\n")
    }
  })

  child.on("error", (err) => {
    if (live.child !== child) return
    workers.delete(sessionId)
    clearSessionGitAuth(sessionId)
    clearSessionDesktopAuth(live)
    cancelWorkspaceCheckpointTimer(live)
    live.running = false
    recordAndBroadcastLine(
      live,
      JSON.stringify({
        kind: "ended",
        ending: "failed",
        text: `Sandbox worker error: ${err.message}`
      })
    )
    schedulePersistFlush(live, true)
    for (const client of Array.from(live.clients)) {
      if (!client.writableEnded) client.end()
    }
    live.clients.clear()
    live.primaryClient = null
  })

  child.on("exit", (code, signal) => {
    if (live.child !== child) return
    workers.delete(sessionId)
    clearSessionGitAuth(sessionId)
    clearSessionDesktopAuth(live)
    cancelWorkspaceCheckpointTimer(live)
    const wasRunning = live.running
    live.running = false
    // During graceful container SIGTERM shutdown, preserve the active turn as resumable
    // instead of writing a permanent terminal `failed` event into Postgres!
    if (!live.shuttingDown && ((code !== 0 && code !== null) || wasRunning)) {
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "ended",
          ending: live.userStopped ? "stopped" : "failed",
          text: live.userStopped
            ? ""
            : live.stderrTail.trim() ||
              `Sandbox worker exited (code=${String(code)}, signal=${String(signal)})`
        })
      )
    }
    schedulePersistFlush(live, true)
    if (!live.shuttingDown) {
      for (const client of Array.from(live.clients)) {
        if (!client.writableEnded) client.end()
      }
      live.clients.clear()
      live.primaryClient = null
    }
  })
}

export const recycleOaWorkerForRuntime = async (
  live: LiveSandboxWorker,
  provider: SandboxProviderKind,
  providerAccountId: string,
  nextRuntimeKey: string
): Promise<void> => {
  const prevChild = live.child
  live.provider = provider
  live.providerAccountId = providerAccountId
  live.harness = "oa-worker"
  live.runtimeKey = nextRuntimeKey
  live.workerReady = false
  live.recalled = false
  live.lastPinned = ""
  live.pendingWrites.length = 0

  const nextChild = await spawnOaWorkerChildForSession({
    sessionId: live.sessionId,
    cwd: live.cwd,
    desktopSecret: live.desktopSecret,
    desktopAuthFile: live.desktopAuthFile,
    providerProxySecret: live.providerProxySecret,
    provider,
    providerAccountId
  })
  live.child = nextChild
  attachOaWorkerChildListeners(live, nextChild)

  if (prevChild) {
    try {
      if (!prevChild.stdin.destroyed && prevChild.stdin.writable) {
        prevChild.stdin.write(encodeStopLine(), "utf8")
      }
      prevChild.kill("SIGTERM")
    } catch (err) { recordNonFatalError("bridge-worker-proc", err) }
  }
}

export const ensureWorker = async (
  sessionId: string,
  requestedCwd?: string,
  opts?: {
    readonly spawnOaWorker?: boolean | undefined
    readonly accountId?: string | undefined
  }
): Promise<LiveSandboxWorker> => {
  const existing = workers.get(sessionId)
  if (
    existing &&
    (existing.child === null || (existing.child.exitCode === null && !existing.child.killed))
  ) {
    existing.lastActiveAt = Date.now()
    if (opts?.accountId && opts.accountId.trim().length > 0) {
      await sessionIsolation.bindAccount(sessionId, opts.accountId.trim())
      if (existing.accountId.length === 0) {
        existing.accountId = opts.accountId.trim()
      }
    }
    if (opts?.spawnOaWorker === true && existing.child === null) {
      await recycleOaWorkerForRuntime(
        existing,
        existing.provider,
        existing.providerAccountId,
        existing.runtimeKey || "oa-worker:managed"
      )
    }
    return existing
  }

  const boundAccount =
    (opts?.accountId ?? "").trim() || (await sessionIsolation.getOwnerAccount(sessionId))
  const cwd = await resolveSessionCwd(sessionId, requestedCwd, boundAccount)
  const desktopSecret = randomBytes(24).toString("hex")
  const providerProxySecret = generateProviderProxySecret()
  const providerTokenSecret = generateProviderTokenSecret()
  const desktopAuthFile = desktopAuthFilePath(sessionId)
  // Zero /tmp credential files: helper CLIs (`oa-desktop`, `oa-chats`, `oa-mcp`,
  // `oa-workspace`, `git-credential-oa`) authenticate strictly via per-session env
  // secrets over loopback HTTP (`127.0.0.1`). Remove any legacy /tmp file if present.
  try {
    fs.rmSync(desktopAuthFile, { force: true })
  } catch (err) { recordNonFatalError("bridge-worker-proc", err) }

  const shouldSpawnOaWorker = opts?.spawnOaWorker !== false
  const child = shouldSpawnOaWorker
    ? await spawnOaWorkerChildForSession({
        sessionId,
        cwd,
        desktopSecret,
        desktopAuthFile,
        providerProxySecret,
        provider: "openagents",
        providerAccountId: "managed_openagents_default"
      })
    : null

  const live: LiveSandboxWorker = {
    sessionId,
    cwd,
    child,
    desktopSecret,
    desktopAuthFile,
    providerProxySecret,
    providerTokenSecret,
    providerAccountId: "managed_openagents_default",
    provider: "openagents",
    harness: "oa-worker",
    runtimeKey: shouldSpawnOaWorker ? "oa-worker:managed" : "",
    nativeDriver: null,
    providerExecution: null,
    lastRateLimited: false,
    clients: new Set(),
    primaryClient: null,
    pendingWrites: [],
    hydratedDirs: new Set(),
    activeRepos: [],
    configuredSetupCommand: undefined,
    lastGitAuth: undefined,
    history: [],
    pendingPersist: [],
    latestTodosLine: null,
    streamSeq: 0,
    running: false,
    gated: false,
    userStopped: false,
    shuttingDown: false,
    accountId: boundAccount,
    projectId: "",
    currentTurnId: makeTurnId(),
    model: "",
    callbackUrl: isAllowedCallbackUrl(DEFAULT_CALLBACK_URL) ? DEFAULT_CALLBACK_URL : "",
    lastPersistedEventId: 0,
    convexDeltaSeq: 0,
    convexDeltaTurnId: "",
    hasUncompactedConvexDeltas: false,
    flushTimer: null,
    flushTimerDelayMs: 0,
    flushing: false,
    flushRetries: 0,
    checkpointTimer: null,
    checkpointing: false,
    dirtySinceCheckpoint: false,
    gitCheckpointQueue: Promise.resolve(),
    baselineCaptured: false,
    setupRan: false,
    turnCount: 0,
    workerReady: false,
    recalled: false,
    lastPinned: "",
    gitAuthSig: "",
    manifestSignature: "",
    lastPhaseKey: "",
    lastActiveAt: Date.now(),
    stderrTail: "",
    sideEffectLedger: [],
    toolReadOnlyCache: new Map(),
    sideEffectPersistSeq: 0,
    turnUsageCount: 0,
    turnPromptChars: 0,
    turnStreamedCharsSinceLastUsage: 0,
    turnCostMicros: 0
  }
  workers.set(sessionId, live)
  workersByDesktopSecret.set(desktopSecret, live)

  // Adopt any passive stream viewers waiting on this sessionId ONLY if they belong to the
  // same account (never attach a foreign-account passive viewer to a bound session).
  const waiting = passiveStreams.get(sessionId)
  if (waiting && waiting.size > 0) {
    passiveStreams.delete(sessionId)
    for (const p of waiting) {
      if (p.res.writableEnded || p.res.destroyed) {
        p.detachTimers()
        continue
      }
      if (live.accountId.length > 0 && p.accountId.length > 0 && p.accountId !== live.accountId) {
        p.detachTimers()
        try {
          p.res.end()
        } catch (err) { recordNonFatalError("bridge-worker-proc", err) }
        continue
      }
      if (!live.accountId && p.accountId.length > 0) {
        await sessionIsolation.bindAccount(sessionId, p.accountId)
        live.accountId = p.accountId
      }
      if (!live.callbackUrl && p.callbackUrl.length > 0) live.callbackUrl = p.callbackUrl
      live.clients.add(p.res)
      if (!isBridgePersisting(live) && live.primaryClient === null) {
        live.primaryClient = p.res
      }
    }
  }

  if (child) {
    attachOaWorkerChildListeners(live, child)
  }
  return live
}
