/**
 * Standalone Linux Sandbox Bridge server for `openagents.com`.
 *
 * Runs inside an isolated Linux container (GCP Cloud Run, GCE, Fly Machine, or Docker)
 * alongside compiled Linux `oa-worker` + `gitguard` + warm pre-baked repo cache.
 *
 * Exposes an authenticated HTTP + NDJSON control plane consumed by `WorkerBackend.makeRemote`:
 *   GET  /health
 *   GET  /sessions/:id/stream   (NDJSON mcworker-wire frames)
 *   POST /sessions/:id/prepare  (optional eager repo hydration)
 *   POST /sessions/:id/turn     (hydrates environment repos, broadcasts user turn, sends MWW_TASK)
 *   POST /sessions/:id/approve  (MWW_ANSWER)
 *   POST /sessions/:id/steer    (MWW_STEER)
 *   POST /sessions/:id/stop     (MWW_STOP / MWW_INTERRUPT)
 *
 * Environment:
 *   PORT / OA_SANDBOX_BRIDGE_PORT (default 8787)
 *   OA_SANDBOX_BRIDGE_HOST        (default 0.0.0.0)
 *   OA_SANDBOX_BRIDGE_TOKEN       (required in production; x-oa-sandbox-token or Bearer)
 *   OA_WORKER_BIN                 (default /usr/local/bin/oa-worker)
 *   OA_SANDBOX_WORKSPACE          (default /workspace)
 *   OA_SANDBOX_REPO_CACHE         (default /workspace-cache)
 *   OA_DEFAULT_REPOS              (default OpenAgentsInc/openagents,OpenAgentsInc/openagents.com)
 */
import { Duration, Effect, Fiber } from "effect"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { isProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import { encodeStopLine } from "@openagentsinc/shared/wire-encode.ts"
import {
  cancelWorkspaceCheckpointTimer,
  handledWorkspaceRoutesHint,
  sendWorkspaceCheckpoint
} from "./bridge-checkpoints.ts"
import {
  clearSessionGitAuth,
  DEFAULT_REPOS,
  pruneOldWorkspacesEffect,
  scanCachedRepos,
  sessionGitEnv
} from "./bridge-git-hydration.ts"
import { sandboxRuntime } from "./sandbox-runtime.ts"
import {
  handleLocalDesktopRoute,
  invokeProgressiveGatewayOp
} from "./bridge-local-gateway.ts"
import { handleLocalLoopbackProxies } from "./bridge-local-proxies.ts"
import { drainPersistQueue } from "./bridge-persistence.ts"
import { handleSessionControlRoute } from "./bridge-session-routes.ts"
import {
  ACTIVE_WORKER_ENGINE,
  assertSessionAccountAccess,
  bridgeLogError,
  bridgeLogInfo,
  checkAuth,
  cloudSyncBridge,
  findWorkerByDesktopSecret,
  HOST,
  IDLE_WORKER_TTL_MS,
  isLoopbackAddress,
  markShuttingDownServer,
  OPENCODE_WORKER_CLI,
  passiveStreams,
  PORT,
  previewManager,
  probeToolchain,
  probeWorkerAuth,
  readCgroupMemory,
  readHeaderAccountId,
  runPeriodicBridgeEffect,
  sendJson,
  sessionIsolation,
  WORKER_BIN,
  workers,
  WORKSPACE_ROOT
} from "./bridge-state.ts"
import { triggerStartupRecovery } from "./bridge-turn-recovery.ts"
import type { BridgeDriverDeps } from "./bridge-turn-runner.ts"
import {
  clearSessionDesktopAuth,
  providerProxy,
  reclaimMemoryPressure
} from "./bridge-worker-proc.ts"
import { handleSandboxHandoffRequest } from "./handoff.ts"
import { handleSandboxPreviewRequest } from "./preview-manager.ts"
import { createSandboxDriver } from "./provider-drivers.ts"
import { handleLocalGatewayMcpRequest } from "./providers.ts"
import {
  handleSandboxWorkspaceRequest,
  rejectRawSessionPathIfInvalid
} from "./workspace.ts"

export type * from "./bridge-types.ts"

const driverDeps: BridgeDriverDeps = {
  createSandboxDriver,
  isProviderHarness
}

export const handleBridgeHttpRequest = async (
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<void> => {
  if (rejectRawSessionPathIfInvalid(req, res)) {
    return
  }
  let url: URL
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`)
  } catch {
    const body = JSON.stringify({ error: "Invalid request URL", code: "invalid_path" })
    res.writeHead(400, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(body))
    })
    res.end(body)
    return
  }
  const pathname = url.pathname

  // Zero-secret loopback provider proxy & short-lived access-token broker (#28).
  // Handles `/local/providers/{anthropic,openai,google}/*` and `POST /local/provider-token`.
  if (await providerProxy.handleRequest(req, res, url)) {
    return
  }

  // Session-scoped loopback proxy for `/usr/local/bin/oa-desktop` inside oa-worker.
  if (await handleLocalDesktopRoute(req, res, pathname)) {
    return
  }

  // Loopback Streamable HTTP MCP JSON-RPC 2.0 endpoint for Phase B native drivers (`POST /local/gateway`)
  if (pathname === "/local/gateway") {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Loopback access only" })
      return
    }
    const rawAuth =
      typeof req.headers["authorization"] === "string" ? req.headers["authorization"].trim() : ""
    const bearerSecret = rawAuth.toLowerCase().startsWith("bearer ") ? rawAuth.slice(7).trim() : ""
    const secHeader =
      req.headers["x-oa-session-secret"] ??
      req.headers["x-oa-gateway-secret"] ??
      req.headers["x-oa-mcp-secret"] ??
      bearerSecret
    const live = findWorkerByDesktopSecret(typeof secHeader === "string" ? secHeader.trim() : "")
    if (!live) {
      sendJson(res, 401, { error: "Invalid session gateway secret" })
      return
    }
    if (!live.accountId) {
      sendJson(res, 400, { error: "No authenticated account bound to this sandbox session yet" })
      return
    }
    await handleLocalGatewayMcpRequest({
      req,
      res,
      invokeOp: (op, args) => invokeProgressiveGatewayOp(live, op, args, req.headers)
    })
    return
  }

  // Remaining session-scoped loopback proxies (`/local/git-credential`, `/local/mcp/*`,
  // `/local/gateway/*`, `/local/memory/*`, `/local/workspace/*`, `/local/chats/*`).
  if (await handleLocalLoopbackProxies(req, res, url, pathname)) {
    return
  }

  if (!checkAuth(req)) {
    sendJson(res, 401, { error: "Unauthorized" })
    return
  }

  if (req.method === "GET" && pathname === "/health") {
    const [auth, cacheMap, toolchain] = await Promise.all([
      probeWorkerAuth(),
      scanCachedRepos(),
      probeToolchain()
    ])
    const cachedRepos = Array.from(cacheMap.keys()).map((lower) => {
      const match = DEFAULT_REPOS.find((d) => d.slug.toLowerCase() === lower)
      return match ? match.slug : lower
    })
    let activeStreams = 0
    for (const w of workers.values()) activeStreams += w.clients.size
    let passiveStreamCount = 0
    for (const set of passiveStreams.values()) passiveStreamCount += set.size
    const memory = readCgroupMemory()
    sendJson(res, 200, {
      ok: auth.ok,
      source: auth.source,
      label: auth.label,
      workerEngine: ACTIVE_WORKER_ENGINE,
      workerBin: WORKER_BIN,
      opencodeWorkerCli: OPENCODE_WORKER_CLI,
      workspaceRoot: WORKSPACE_ROOT,
      activeSessions: workers.size,
      activeStreams,
      passiveStreams: passiveStreamCount,
      memory,
      cloudSyncEnabled: cloudSyncBridge !== null,
      convexEnabled: cloudSyncBridge !== null,
      ...sessionIsolation.healthSummary(),
      cachedRepos,
      defaultRepos: DEFAULT_REPOS.map((r) => r.slug),
      toolchain
    })
    return
  }

  const handledWorkspace = await handleSandboxWorkspaceRequest(req, res, {
    workspaceRoot: WORKSPACE_ROOT,
    worktreeRoot: path.join(WORKSPACE_ROOT, ".worktrees"),
    getGitEnv: (sid) => {
      const live = workers.get(sid)
      return sessionGitEnv(sid, live?.lastGitAuth)
    },
    getLiveSession: handledWorkspaceRoutesHint,
    getSessionIsolation: (sid) =>
      sessionIsolation.ensureSession(sid, { accountId: readHeaderAccountId(req) || undefined }),
    assertSessionAccount: (incoming, sid) => assertSessionAccountAccess(incoming, sid)
  })
  if (handledWorkspace) return

  const handledPreview = await handleSandboxPreviewRequest(req, res, {
    manager: previewManager,
    resolveSessionCwd: (sid) => {
      const live = workers.get(sid)
      if (live) return live.cwd
      const candidate = path.join(WORKSPACE_ROOT, sid)
      // NEVER fall back to WORKSPACE_ROOT (would allow reading assets across sibling sessions).
      return fs.existsSync(candidate) ? candidate : undefined
    },
    getSessionUid: (sid) => {
      const uid = sessionIsolation.getSession(sid)?.uid
      if (uid !== undefined) return uid
      // When OS UID isolation is active and this session has not spawned yet, pass an
      // impossible UID (-1) so port discovery never returns sibling tenants' dev servers.
      return sessionIsolation.enableUidIsolation ? -1 : undefined
    },
    assertSessionAccount: (incoming, sid) => assertSessionAccountAccess(incoming, sid)
  })
  if (handledPreview) return

  const handledHandoff = await handleSandboxHandoffRequest(req, res, {
    workspaceRoot: WORKSPACE_ROOT,
    getLiveSession: (sid) => {
      const w = workers.get(sid)
      if (!w) return undefined
      return {
        cwd: w.cwd,
        activeRepos: w.activeRepos,
        gitEnv: sessionGitEnv(sid, w.lastGitAuth),
        resetRecall: () => {
          w.recalled = false
        }
      }
    },
    getSessionIsolation: (sid) =>
      sessionIsolation.ensureSession(sid, { accountId: readHeaderAccountId(req) || undefined }),
    assertSessionAccount: (incoming, sid) => assertSessionAccountAccess(incoming, sid)
  })
  if (handledHandoff) return

  if (await handleSessionControlRoute(req, res, url, pathname, driverDeps)) {
    return
  }

  sendJson(res, 404, { error: "Not found" })
}

export const createBridgeHttpServer = (): http.Server =>
  http.createServer((req, res) => {
    void handleBridgeHttpRequest(req, res).catch((err) => {
      const safeMsg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
      bridgeLogError(`[bridge] unhandled HTTP request error: ${safeMsg}`)
      if (res.writableEnded || res.destroyed) return
      if (res.headersSent) {
        try {
          res.end()
        } catch (endErr) {
          recordNonFatalError("bridge-server", endErr, "httpError.end")
          try {
            res.destroy()
          } catch (destroyErr) {
            recordNonFatalError("bridge-server", destroyErr, "httpError.destroy")
          }
        }
        return
      }
      try {
        sendJson(res, 500, { error: safeMsg })
      } catch (sendErr) {
        recordNonFatalError("bridge-server", sendErr, "httpError.sendJson")
        try {
          res.destroy()
        } catch (destroyErr) {
          recordNonFatalError("bridge-server", destroyErr, "httpError.destroyFallback")
        }
      }
    })
  })

const startBridgeDaemon = () => {
  const server = createBridgeHttpServer()

  // Periodically reap idle oa-worker processes with no connected stream clients
  // so RAM and Cloud Run tmpfs workspaces never grow unbounded — NEVER reap a
  // worker that is actively running a turn or still flushing persisted events.
  const idleReaperFiber = sandboxRuntime.runFork(
    runPeriodicBridgeEffect(
      60_000,
      Effect.gen(function* () {
        const now = Date.now()
        let reaped = 0
        for (const [sid, live] of workers.entries()) {
          if (
            !live.running &&
            live.pendingPersist.length === 0 &&
            !live.flushing &&
            live.clients.size === 0 &&
            now - live.lastActiveAt > IDLE_WORKER_TTL_MS
          ) {
            workers.delete(sid)
            clearSessionGitAuth(sid)
            clearSessionDesktopAuth(live)
            reaped += 1
            const reapedChild = live.child
            live.child = null
            if (reapedChild) {
              try {
                reapedChild.stdin.write(encodeStopLine(), "utf8")
                reapedChild.kill("SIGTERM")
              } catch (err) {
                recordNonFatalError("bridge-server", err, "idleReaper.killChild")
              }
            }
            yield* sessionIsolation.reapSessionEffect(sid, { removeWorkspace: false })
          }
        }
        if (reaped > 0) {
          yield* pruneOldWorkspacesEffect("")
        }
      })
    )
  )

  // Proactive cgroup memory pressure watchdog: evicts idle tmpfs workspaces and idle workers
  // cleanly (after checkpointing dirty repos) before Cloud Run can SIGKILL the container.
  const memoryWatchdogFiber = sandboxRuntime.runFork(
    runPeriodicBridgeEffect(
      10_000,
      Effect.promise(() => reclaimMemoryPressure())
    )
  )

  const shutdown = () => {
    if (!markShuttingDownServer()) return
    sandboxRuntime.runFork(Fiber.interrupt(idleReaperFiber))
    sandboxRuntime.runFork(Fiber.interrupt(memoryWatchdogFiber))
    void previewManager.dispose()
    try {
      server.close()
    } catch (err) {
      recordNonFatalError("bridge-server", err, "shutdown.serverClose")
    }
    for (const set of passiveStreams.values()) {
      for (const p of set) {
        p.detachTimers()
        if (!p.res.writableEnded && !p.res.destroyed) {
          try {
            p.res.write(
              `${JSON.stringify({ kind: "stream_rollover", reason: "sandbox_shutdown" })}\n`
            )
            p.res.end()
          } catch (err) {
            recordNonFatalError("bridge-server", err, "shutdown.passiveRollover")
          }
        }
      }
    }
    passiveStreams.clear()

    const activeWorkers = Array.from(workers.values())
    const drainAll = async () => {
      await Promise.all(
        activeWorkers.map(async (live) => {
          live.shuttingDown = true
          cancelWorkspaceCheckpointTimer(live)
          const shouldHandoff = live.running && !live.userStopped
          // Stop native driver (if any) and oa-worker child cleanly BEFORE checkpointing so no file writes race with checkpoint capture.
          if (live.nativeDriver) {
            const drv = live.nativeDriver
            live.nativeDriver = null
            await drv.dispose().catch((err) => {
              recordNonFatalError("bridge-server", err, "shutdown.disposeDriver")
            })
          }
          const liveChild = live.child
          live.child = null
          if (liveChild) {
            try {
              if (!liveChild.stdin.destroyed && liveChild.stdin.writable) {
                liveChild.stdin.write(encodeStopLine(), "utf8")
              }
              liveChild.kill("SIGTERM")
            } catch (err) {
              recordNonFatalError("bridge-server", err, "shutdown.killChild")
            }
          }
          if (shouldHandoff) {
            await sendWorkspaceCheckpoint(live, "shutdown")
          }
          await drainPersistQueue(live, 4_000)
          // Signal connected streams that this is a graceful container handoff, not a turn failure.
          for (const client of Array.from(live.clients)) {
            if (!client.writableEnded && !client.destroyed) {
              try {
                client.write(
                  `${JSON.stringify({ kind: "stream_rollover", reason: "sandbox_shutdown" })}\n`
                )
                client.end()
              } catch (err) {
                recordNonFatalError("bridge-server", err, "shutdown.clientRollover")
              }
            }
          }
          live.clients.clear()
          live.primaryClient = null
          clearSessionGitAuth(live.sessionId)
          clearSessionDesktopAuth(live)
        })
      )
    }

    sandboxRuntime.runFork(
      Effect.promise(() => drainAll()).pipe(
        Effect.timeoutOption(Duration.millis(8_500)),
        Effect.ensuring(
          Effect.sync((): void => {
            process.exit(0)
          })
        ),
        Effect.asVoid
      )
    )
  }

  process.on("SIGTERM", shutdown)
  process.on("SIGINT", shutdown)

  void sessionIsolation.init()
  fs.mkdirSync(WORKSPACE_ROOT, { recursive: true })
  void scanCachedRepos().then((map) => {
    bridgeLogInfo(
      `OpenAgents Linux Sandbox Bridge listening on http://${HOST}:${PORT} ` +
        `(workspace=${WORKSPACE_ROOT}, cachedRepos=${Array.from(map.keys()).join(",") || "none"})`
    )
  })
  server.listen(PORT, HOST, () => {
    triggerStartupRecovery(driverDeps)
  })
}

const isMainModule = (() => {
  const entry = process.argv[1]
  if (typeof entry !== "string" || entry.length === 0) return false
  const selfPath = fileURLToPath(import.meta.url)
  try {
    return fs.realpathSync(entry) === fs.realpathSync(selfPath)
  } catch {
    return path.resolve(entry) === path.resolve(selfPath)
  }
})()

if (isMainModule) {
  startBridgeDaemon()
}
