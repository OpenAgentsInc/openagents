/**
 * Multi-instance atomic Convex & Control Plane startup turn recovery for
 * `src/sandbox/bridge-server.ts`.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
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
  bridgeLogInfo,
  bridgeLogWarning,
  BridgeTransportError,
  cloudSyncBridge,
  DEFAULT_CALLBACK_URL,
  fetchBridgeWithTimeoutEffect,
  isAllowedCallbackUrl,
  isShuttingDownServer,
  PORT,
  PRE_HYDRATE_MEMORY_PCT,
  RECOVERY_INITIAL_DELAY_MS,
  resolveControlPlaneOrigin,
  sessionIsolation,
  shortModelName,
  sleepBridgeEffect,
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
import { CloudSyncBridgeError, type CloudSyncTurnDoc } from "./cloud-sync-client.ts"
import type { NativeProviderHarness } from "./provider-drivers.ts"
import { buildSessionIsolationEnv } from "./session-isolation.ts"
import { sandboxRuntime } from "./sandbox-runtime.ts"

export const resumeTurnFromCloudSync = async (
  claimedTurn: CloudSyncTurnDoc,
  attempt: number,
  deps: BridgeDriverDeps
): Promise<boolean> => {
  if (!cloudSyncBridge) return false
  if (claimedTurn.compute === "local" || claimedTurn.request?.local === true) return false
  const sessionId = claimedTurn.conversationId
  const existing = workers.get(sessionId)
  if (existing && existing.running) return false

  let checkpoint: WorkspaceCheckpoint | undefined = undefined
  if (claimedTurn.checkpointStorageId) {
    try {
      const blob = await cloudSyncBridge.downloadBlobBytes(
        claimedTurn.checkpointStorageId,
        { accountId: claimedTurn.accountId }
      )
      if (blob !== null) {
        const decoded: unknown = JSON.parse(Buffer.from(blob).toString("utf8"))
        checkpoint = parseWorkspaceCheckpoint(decoded)
      }
    } catch (err) {
      recordNonFatalError("bridge-turn-recovery", err, "downloadCheckpointBlob")
    }
  }
  if (!checkpoint) {
    checkpoint = parseWorkspaceCheckpoint(claimedTurn.snapshot?.workspace)
  }

  const [priorEvents, priorDeltas] = await Promise.all([
    cloudSyncBridge
      .listEvents({
        accountId: claimedTurn.accountId,
        conversationId: sessionId,
        limit: 500
      })
      .catch(() => []),
    cloudSyncBridge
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

  const live = await ensureWorker(sessionId, claimedTurn.request.cwd || undefined, {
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
      void prevDriver.dispose().catch((err) => {
        recordNonFatalError("bridge-turn-recovery", err, "disposePrevDriver")
      })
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
      await recycleOaWorkerForRuntime(live, live.provider, live.providerAccountId, desiredRuntimeKey)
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
      } catch (err) {
        recordNonFatalError("bridge-turn-recovery", err, "stopPrevOaChild")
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
        void prevDriver.dispose().catch((err) => {
          recordNonFatalError("bridge-turn-recovery", err, "disposeNativeDriver")
        })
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
    const resumeIso = await sessionIsolation.ensureSession(sessionId, { cwd: live.cwd })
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

/**
 * Exponential-backoff startup recovery retry loop honoring `TestClock`,
 * stopping immediately when `isStopping()` returns true or `attempt` returns `"done"`.
 */
export const runStartupRecoveryLoopEffect = <R = never>(opts: {
  readonly initialDelayMs: number
  readonly maxDelayMs?: number | undefined
  readonly maxAttempts: number
  readonly isStopping: () => boolean
  readonly attempt: (attemptNumber: number) => Effect.Effect<"done" | "retry", never, R>
}): Effect.Effect<void, never, R> =>
  Effect.gen(function*() {
    const maxDelayMs = opts.maxDelayMs ?? 15_000
    let delayMs = Math.max(0, opts.initialDelayMs)
    for (let attempt = 1; attempt <= opts.maxAttempts; attempt += 1) {
      if (opts.isStopping()) return
      yield* sleepBridgeEffect(delayMs)
      if (opts.isStopping()) return
      const outcome = yield* opts.attempt(attempt)
      if (outcome === "done") return
      delayMs = Math.min(maxDelayMs, Math.max(1, delayMs) * 2)
    }
  })

export const resumeTurnFromConvex = resumeTurnFromCloudSync

export const triggerStartupRecovery = (deps: BridgeDriverDeps) => {
  if (cloudSyncBridge !== null) {
    const bridge = cloudSyncBridge
    sandboxRuntime.runFork(
      runStartupRecoveryLoopEffect({
        initialDelayMs: RECOVERY_INITIAL_DELAY_MS,
        maxAttempts: 5,
        isStopping: isShuttingDownServer,
        attempt: () =>
          Effect.tryPromise({
            try: async () => {
              const candidates = await bridge.listRecoverableTurns({
                maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
                limit: 50
              })
              let resumedCount = 0
              for (const candidate of candidates) {
                if (isShuttingDownServer()) return "done" as const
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
                  const ok = await resumeTurnFromCloudSync(claim.turn, claim.attempt, deps)
                  if (ok) resumedCount += 1
                }
              }
              if (resumedCount > 0) {
                bridgeLogInfo(`[bridge] cloud-sync startup recovery resumed ${resumedCount} active turn(s)`)
              }
              return "done" as const
            },
            catch: (err) =>
              err instanceof CloudSyncBridgeError
                ? err
                : new BridgeTransportError({
                    message: err instanceof Error ? err.message : String(err),
                    cause: err
                  })
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof CloudSyncBridgeError && !err.retryable) {
                bridgeLogWarning(
                  `[bridge] cloud-sync startup recovery stopped (${err.status}): ${err.message.slice(0, 200)}`
                )
                return Effect.succeed("done" as const)
              }
              recordNonFatalError("bridge-turn-recovery", err, "cloudSyncRecovery.attempt")
              return Effect.succeed("retry" as const)
            })
          )
      })
    )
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
  sandboxRuntime.runFork(
    runStartupRecoveryLoopEffect({
      initialDelayMs: RECOVERY_INITIAL_DELAY_MS,
      maxAttempts: 5,
      isStopping: isShuttingDownServer,
      attempt: () =>
        fetchBridgeWithTimeoutEffect(
          `${cpOrigin}/api/internal/sandbox/recover`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
            },
            body: JSON.stringify({ reason: "bridge_startup" })
          },
          15_000
        ).pipe(
          Effect.flatMap((res) =>
            Effect.promise(async () => {
              if (res.ok) {
                const data = (await res.json().catch((err) => {
                  recordNonFatalError("bridge-turn-recovery", err, "httpRecovery.parseJson")
                  return {}
                })) as { recovered?: ReadonlyArray<unknown> }
                const count = Array.isArray(data.recovered) ? data.recovered.length : 0
                if (count > 0) {
                  bridgeLogInfo(`[bridge] startup recovery resumed ${count} active turn(s)`)
                }
                return "done" as const
              }
              if (res.status >= 400 && res.status < 500 && res.status !== 429) {
                return "done" as const
              }
              return "retry" as const
            })
          ),
          Effect.catch((err) => {
            recordNonFatalError("bridge-turn-recovery", err, "httpRecovery.attempt")
            return Effect.succeed("retry" as const)
          })
        )
    })
  )
}
