/**
 * Multi-instance atomic Convex & Control Plane startup turn recovery for
 * `src/sandbox/bridge-server.ts`.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import fs from "node:fs"
import path from "node:path"
import {
  isProviderPermissionMode,
  prefixModelForOpenRouterLoopback,
  type ProviderHarness,
  type ProviderPermissionMode
} from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  buildContinuationPrompt,
  MAX_AUTO_RESUME_ATTEMPTS,
  parseWorkspaceCheckpoint,
  summarizeInterruptedTurnEvents,
  type MinimalTurnEvent,
  type WorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"
import { encodeStopLine, encodeTaskLine } from "@openagentsinc/shared/wire-encode.ts"
import { restoreWorkspaceCheckpoint } from "./bridge-checkpoints.ts"
import {
  DEFAULT_REPOS,
  fetchLiveDesktopHosts,
  parseRequestedRepos,
  prepareSessionRepos,
  sessionGitEnv,
  writeWorkspaceManifest
} from "./bridge-git-hydration.ts"
import {
  drainPersistQueue,
  emitPhase,
  recordAndBroadcastLine,
  recordCanonicalNativeEvent
} from "./bridge-persistence.ts"
import {
  convexBridge,
  DEFAULT_CALLBACK_URL,
  isAllowedCallbackUrl,
  isShuttingDownServer,
  PORT,
  PRE_HYDRATE_MEMORY_PCT,
  RECOVERY_INITIAL_DELAY_MS,
  resolveControlPlaneOrigin,
  sessionIsolation,
  shortModelName,
  TOKEN,
  workers
} from "./bridge-state.ts"
import type { BridgeDriverDeps } from "./bridge-turn-runner.ts"
import {
  ensureWorker,
  fetchProviderExecutionFromControlPlane,
  providerProxy,
  reclaimMemoryPressure,
  recycleOaWorkerForRuntime,
  writeWorkerLine
} from "./bridge-worker-proc.ts"
import { ConvexBridgeError, type ConvexTurnDoc } from "./convex-client.ts"
import type { NativeProviderHarness } from "./provider-drivers.ts"
import { buildSessionIsolationEnv } from "./session-isolation.ts"

export const resumeTurnFromConvex = async (
  claimedTurn: ConvexTurnDoc,
  attempt: number,
  deps: BridgeDriverDeps
): Promise<boolean> => {
  if (!convexBridge) return false
  if (claimedTurn.compute === "local" || claimedTurn.request?.local === true) return false
  const sessionId = claimedTurn.conversationId
  const existing = workers.get(sessionId)
  if (existing && existing.running) return false

  let checkpoint: WorkspaceCheckpoint | undefined = undefined
  if (claimedTurn.checkpointStorageId) {
    try {
      const blob = await convexBridge.downloadBlobFromConvexStorage(
        claimedTurn.checkpointStorageId,
        { accountId: claimedTurn.accountId }
      )
      if (blob !== null) {
        const decoded: unknown = JSON.parse(Buffer.from(blob).toString("utf8"))
        checkpoint = parseWorkspaceCheckpoint(decoded)
      }
    } catch {
      // fall back to inline workspace checkpoint if storage blob download fails
    }
  }
  if (!checkpoint) {
    checkpoint = parseWorkspaceCheckpoint(claimedTurn.snapshot?.workspace)
  }

  const [priorEvents, priorDeltas] = await Promise.all([
    convexBridge
      .listEvents({
        accountId: claimedTurn.accountId,
        conversationId: sessionId,
        limit: 500
      })
      .catch(() => []),
    convexBridge
      .listStreamDeltas({
        accountId: claimedTurn.accountId,
        turnId: claimedTurn.turnId
      })
      .catch(() => [])
  ])

  const minimalEvents: Array<MinimalTurnEvent> = [
    ...priorEvents.map((ev) => ({
      turn: ev.turnId,
      kind: ev.kind,
      text: ev.text,
      toolId: ev.toolId,
      toolName: ev.toolName,
      toolArgs: ev.toolArgs,
      stopReason: ev.stopReason,
      failed: ev.failed,
      createdAtMs: ev.createdMs
    })),
    ...priorDeltas.map((d) => ({
      turn: d.turnId,
      kind: d.kind,
      text: d.text,
      toolName: "",
      toolArgs: "",
      failed: false,
      createdAtMs: d.createdMs
    }))
  ]

  const summary = summarizeInterruptedTurnEvents(minimalEvents, claimedTurn.turnId)
  const continuationTask = buildContinuationPrompt({
    originalTask: claimedTurn.request.task,
    summary,
    attempt,
    maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
    checkpoint,
    reason: "bridge_startup"
  })

  const requestedProviderAccountId =
    typeof claimedTurn.request.providerAccountId === "string" &&
    claimedTurn.request.providerAccountId.trim().length > 0
      ? claimedTurn.request.providerAccountId.trim()
      : "managed_openagents_default"
  const requestedHarness: ProviderHarness = deps.isProviderHarness(claimedTurn.request.harness)
    ? claimedTurn.request.harness
    : "oa-worker"

  const live = ensureWorker(sessionId, claimedTurn.request.cwd || undefined, {
    spawnOaWorker: false
  })
  live.accountId = claimedTurn.accountId
  live.currentTurnId = claimedTurn.turnId
  live.sideEffectLedger = [...summary.sideEffects.entries]
  live.model = claimedTurn.model || claimedTurn.request.model || ""
  if (
    claimedTurn.request.callbackUrl &&
    isAllowedCallbackUrl(claimedTurn.request.callbackUrl)
  ) {
    live.callbackUrl = claimedTurn.request.callbackUrl
  }
  live.convexDeltaSeq = priorDeltas.reduce((max, d) => Math.max(max, d.deltaSeq), 0)
  live.convexDeltaTurnId = claimedTurn.turnId
  live.hasUncompactedConvexDeltas = priorDeltas.length > 0
  live.turnCount += 1
  live.running = true
  live.userStopped = false
  live.lastPhaseKey = ""
  live.turnUsageCount = 0
  live.turnPromptChars = claimedTurn.request.task.length
  live.turnStreamedCharsSinceLastUsage = 0
  live.turnCostMicros = 0

  let isByoProvider = false
  if (requestedProviderAccountId !== "managed_openagents_default") {
    try {
      const fetched = await fetchProviderExecutionFromControlPlane({
        sessionId,
        accountId: live.accountId,
        providerAccountId: requestedProviderAccountId,
        fallbackProvider: "openagents",
        callbackUrl: live.callbackUrl,
        forceRefresh: false
      })
      live.provider = fetched.provider
      live.providerAccountId = requestedProviderAccountId
      live.harness = requestedHarness
      live.providerExecution = {
        providerAccountId: requestedProviderAccountId,
        provider: fetched.provider,
        harness: requestedHarness,
        authKind: fetched.authKind,
        credentials: fetched.credential
      }
      isByoProvider =
        fetched.provider === "anthropic" ||
        fetched.provider === "openai" ||
        fetched.provider === "google"
      providerProxy.registerSession({
        sessionId,
        accountId: live.accountId,
        providerAccountId: requestedProviderAccountId,
        provider: fetched.provider,
        providerProxySecret: live.providerProxySecret,
        providerTokenSecret: live.providerTokenSecret,
        desktopSecret: live.desktopSecret,
        initialCredential: fetched.credential
      })
    } catch (err) {
      // NEVER silently fall back to OpenAgents Managed credits when a BYO provider account cannot be restored!
      const msg = `Unable to restore provider account "${requestedProviderAccountId}" after sandbox restart: ${err instanceof Error ? err.message : String(err)}`
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "ended",
          ending: "failed",
          text: msg
        })
      )
      live.running = false
      await drainPersistQueue(live, 4_000)
      return false
    }
  } else {
    live.provider = "openagents"
    live.providerAccountId = "managed_openagents_default"
    live.harness = requestedHarness
    live.providerExecution = null
    providerProxy.evictSession(sessionId)
  }

  recordAndBroadcastLine(
    live,
    JSON.stringify({
      kind: "turn",
      turn: live.turnCount,
      turnId: live.currentTurnId,
      source: "resume",
      id: `resume-turn-${live.turnCount}`,
      text: ""
    })
  )

  const repos = parseRequestedRepos(claimedTurn.request.repos) ?? DEFAULT_REPOS
  live.activeRepos = repos
  const missingRepos = repos.filter(
    (r) => !live.hydratedDirs.has(r.dir) && !fs.existsSync(path.join(live.cwd, r.dir, ".git"))
  )
  if (missingRepos.length > 0) {
    emitPhase(
      live,
      "cloning_repos",
      "Cloning repositories…",
      missingRepos.map((r) => r.dir).join(", ")
    )
  } else {
    emitPhase(live, "resuming_turn", "Resuming interrupted turn…")
  }
  const [, liveDesktopHosts] = await Promise.all([
    prepareSessionRepos(live, repos, claimedTurn.request.setupCommand, undefined, {
      skipManifest: true,
      onPhase: (phase, label, detail) => emitPhase(live, phase, label, detail)
    }),
    fetchLiveDesktopHosts(live)
  ])

  let checkpointRestored:
    | { readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> }
    | undefined = undefined
  if (checkpoint && checkpoint.repos.length > 0) {
    emitPhase(
      live,
      "restoring_checkpoint",
      "Restoring workspace checkpoint…",
      checkpoint.repos.map((r) => r.dir).join(", ")
    )
    checkpointRestored = await restoreWorkspaceCheckpoint(
      live.cwd,
      checkpoint,
      sessionIsolation.getSession(live.sessionId)
    )
  }

  const restoredNote =
    checkpointRestored && checkpointRestored.appliedRepos.length > 0
      ? `Sandbox restarted mid-turn — restored workspace checkpoint (${checkpointRestored.appliedRepos.join(", ")}) and continuing automatically.`
      : "Sandbox restarted mid-turn — continuing automatically."
  recordAndBroadcastLine(
    live,
    JSON.stringify({
      kind: "thought",
      text: restoredNote
    })
  )

  await writeWorkspaceManifest(
    live.cwd,
    repos,
    sessionGitEnv(live.sessionId),
    liveDesktopHosts,
    undefined,
    sessionIsolation.getSession(live.sessionId)
  )

  if (requestedHarness === "oa-worker") {
    if (live.nativeDriver) {
      const prevDriver = live.nativeDriver
      live.nativeDriver = null
      void prevDriver.dispose().catch(() => undefined)
    }
    const desiredRuntimeKey = isByoProvider
      ? `oa-worker:${live.provider}:${live.providerAccountId}`
      : "oa-worker:managed"
    if (
      !live.child ||
      live.child.exitCode !== null ||
      live.child.killed ||
      live.runtimeKey !== desiredRuntimeKey
    ) {
      recycleOaWorkerForRuntime(live, live.provider, live.providerAccountId, desiredRuntimeKey)
    }
    if (!live.workerReady) {
      emitPhase(live, "starting_worker", "Starting agent runtime…")
    } else {
      emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
    }
    const effectiveModel =
      isByoProvider && live.model
        ? prefixModelForOpenRouterLoopback(live.provider, live.model)
        : live.model || undefined
    writeWorkerLine(
      live,
      encodeTaskLine({
        task: continuationTask,
        session: sessionId,
        cwd: live.cwd,
        gated: claimedTurn.request.gated === true,
        model: effectiveModel,
        effort: claimedTurn.request.effort,
        mode: claimedTurn.request.mode ?? "auto"
      })
    )
  } else {
    if (live.child !== null) {
      const prevOaChild = live.child
      live.child = null
      live.workerReady = false
      try {
        if (!prevOaChild.stdin.destroyed && prevOaChild.stdin.writable) {
          prevOaChild.stdin.write(encodeStopLine(), "utf8")
        }
        prevOaChild.kill("SIGTERM")
      } catch {
        // ignore
      }
    }
    const desiredRuntimeKey = `native:${requestedHarness}:${live.provider}:${live.providerAccountId}`
    if (
      !live.nativeDriver ||
      live.nativeDriver.harness !== requestedHarness ||
      live.runtimeKey !== desiredRuntimeKey
    ) {
      if (live.nativeDriver) {
        const prevDriver = live.nativeDriver
        live.nativeDriver = null
        void prevDriver.dispose().catch(() => undefined)
      }
      live.runtimeKey = desiredRuntimeKey
      live.nativeDriver = deps.createSandboxDriver(requestedHarness as NativeProviderHarness, {
        onEvent: (ev) => recordCanonicalNativeEvent(live, ev)
      })
    }
    emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
    const loopbackBaseUrl = `http://127.0.0.1:${PORT}`
    const resumePermMode: ProviderPermissionMode = isProviderPermissionMode(claimedTurn.request.mode)
      ? claimedTurn.request.mode
      : claimedTurn.request.gated === true
        ? "default"
        : "bypass"
    const resumeIso = sessionIsolation.ensureSession(sessionId, { cwd: live.cwd })
    void live.nativeDriver.sendTurn({
      sessionId,
      turnId: live.currentTurnId,
      task: continuationTask,
      cwd: live.cwd,
      model: live.model,
      effort: claimedTurn.request.effort,
      permissionMode: resumePermMode,
      gated: claimedTurn.request.gated === true,
      provider: live.provider,
      providerAccountId: live.providerAccountId,
      ...(live.providerExecution?.authKind !== undefined
        ? { authKind: live.providerExecution.authKind }
        : {}),
      loopbackBaseUrl,
      providerProxySecret: live.providerProxySecret,
      providerTokenSecret: live.providerTokenSecret,
      desktopAuthFile: live.desktopAuthFile,
      mcpGatewayUrl: `${loopbackBaseUrl}/local/gateway`,
      mcpGatewaySecret: live.desktopSecret,
      uid: resumeIso.uid,
      gid: resumeIso.gid,
      isolationEnv: buildSessionIsolationEnv(resumeIso)
    })
  }
  return true
}

export const triggerStartupRecovery = (deps: BridgeDriverDeps) => {
  if (convexBridge !== null) {
    const bridge = convexBridge
    const maxAttempts = 5
    const runConvexRecovery = async () => {
      let delayMs = RECOVERY_INITIAL_DELAY_MS
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (isShuttingDownServer()) return
        await new Promise((r) => setTimeout(r, delayMs))
        if (isShuttingDownServer()) return
        try {
          const candidates = await bridge.listRecoverableTurns({
            maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
            limit: 50
          })
          let resumedCount = 0
          for (const candidate of candidates) {
            if (isShuttingDownServer()) return
            if (candidate.compute === "local" || candidate.request?.local === true) continue
            if (workers.get(candidate.conversationId)?.running) continue
            await reclaimMemoryPressure(candidate.conversationId, PRE_HYDRATE_MEMORY_PCT)
            const claim = await bridge.claimTurnForResume({
              accountId: candidate.accountId,
              turnId: candidate.turnId,
              reason: "bridge_startup",
              maxAttempts: MAX_AUTO_RESUME_ATTEMPTS
            })
            if (claim.claimed && claim.turn) {
              const ok = await resumeTurnFromConvex(claim.turn, claim.attempt, deps)
              if (ok) resumedCount += 1
            }
          }
          if (resumedCount > 0) {
            console.log(`[bridge] convex startup recovery resumed ${resumedCount} active turn(s)`)
          }
          return
        } catch (err) {
          if (err instanceof ConvexBridgeError && !err.retryable) {
            console.warn(
              `[bridge] convex startup recovery stopped (${err.status}): ${err.message.slice(0, 200)}`
            )
            return
          }
        }
        delayMs = Math.min(15_000, delayMs * 2)
      }
    }
    void runConvexRecovery()
    return
  }

  if (
    DEFAULT_CALLBACK_URL.length === 0 &&
    (process.env["OA_CONTROL_PLANE_ORIGIN"] ?? "").trim().length === 0
  ) {
    return
  }
  const cpOrigin = resolveControlPlaneOrigin(DEFAULT_CALLBACK_URL)
  if (!cpOrigin) return
  const maxAttempts = 5
  const run = async () => {
    let delayMs = RECOVERY_INITIAL_DELAY_MS
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (isShuttingDownServer()) return
      await new Promise((r) => setTimeout(r, delayMs))
      if (isShuttingDownServer()) return
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 15_000)
        try {
          const res = await fetch(`${cpOrigin}/api/internal/sandbox/recover`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
            },
            body: JSON.stringify({ reason: "bridge_startup" }),
            signal: controller.signal
          })
          if (res.ok) {
            const data = (await res.json().catch(() => ({}))) as {
              recovered?: ReadonlyArray<unknown>
            }
            const count = Array.isArray(data.recovered) ? data.recovered.length : 0
            if (count > 0) {
              console.log(`[bridge] startup recovery resumed ${count} active turn(s)`)
            }
            return
          }
          if (res.status >= 400 && res.status < 500 && res.status !== 429) {
            return
          }
        } finally {
          clearTimeout(timer)
        }
      } catch {
        // retry on transient network error
      }
      delayMs = Math.min(15_000, delayMs * 2)
    }
  }
  void run()
}
