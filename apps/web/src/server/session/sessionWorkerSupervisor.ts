import { Deferred, Effect, Scope } from "effect"
import { settleMessageActivity } from "@openagentsinc/shared/activity-fold.ts"
import { isCanonicalAgentQModelId } from "@openagentsinc/shared/agent-q-routing.ts"
import {
  computeInferenceCostMicros,
  isManagedProviderAccountId,
  resolveBillingAccountId
} from "@openagentsinc/shared/credits.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import { classifyProviderUsageLimit } from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  AUTO_RESUME_MAX_AGE_MS,
  isTurnActivityStale,
  TURN_STATE_CANCELLED,
  TURN_STATE_RUNNING
} from "@openagentsinc/shared/turn-recovery.ts"
import { captureGitCheckpointAtRoot } from "../../sandbox/workspace.ts"
import { notifyRuntimeSupervisionEvent } from "../MobilePushService.ts"
import type { AttachedWorkerSession, SandboxBridgeError } from "../SandboxBridge.ts"
import { applyWorkerEvent } from "./sessionEventReducer.ts"
import {
  type ManagedSession,
  type SessionHubDeps,
  SessionHubError,
  sessionKey
} from "./sessionHubTypes.ts"
import type { SessionRecoveryAndGoals } from "./sessionRecoveryAndGoals.ts"
import { sessionEffectRuntime, type SessionStateManager } from "./sessionStateManager.ts"
import type { SessionTurnContextHelpers } from "./sessionTurnContext.ts"

export const createSessionWorkerSupervisor = (
  deps: SessionHubDeps,
  turnCtx: SessionTurnContextHelpers,
  stateMgr: SessionStateManager,
  recoveryAndGoals: SessionRecoveryAndGoals
) => {
  const {
    store,
    backend,
    providerAccountServiceOpt,
    mobilePushOpt,
    creditLedgerOpt,
    sessions,
    pendingAttach
  } = deps

  const forkInSession = <A, E>(
    managed: ManagedSession,
    eff: Effect.Effect<A, E>
  ): void => {
    sessionEffectRuntime.runFork(eff.pipe(Effect.ignore, Effect.forkIn(managed.scope)))
  }

  const enqueueInSession = <A, E>(
    managed: ManagedSession,
    chain: Promise<void>,
    eff: Effect.Effect<A, E>
  ): Promise<void> =>
    chain.then(
      () =>
        new Promise<void>((resolve) => {
          sessionEffectRuntime.runFork(
            eff.pipe(
              Effect.ignore,
              Effect.ensuring(Effect.sync(resolve)),
              Effect.forkIn(managed.scope)
            )
          )
        })
    )

  const attachWorker = Effect.fn("SessionWorkerSupervisor.attachWorker")(function*(
    accountId: string,
    accountKind: "person" | "dev",
    sessionId: string,
    requestedCwd?: string,
    callbackUrl?: string,
    opts?: { readonly readOnlyAttach?: boolean | undefined }
  ): Effect.fn.Return<ManagedSession, SessionHubError> {
      const managed = yield* stateMgr.ensureManaged(accountId, sessionId, requestedCwd)
      managed.accountKind = accountKind
      if (callbackUrl && callbackUrl.length > 0) {
        managed.lastCallbackUrl = callbackUrl
      }
      if (managed.worker !== null) {
        managed.lastActiveAt = Date.now()
        return managed
      }

      if (backend.mode === "unattached") {
        const attached = yield* backend
          .attach({
            accountId,
            accountKind,
            sessionId,
            cwd: managed.snapshot.cwd,
            onEvent: () => undefined,
            onExit: () => undefined
          })
          .pipe(Effect.provideService(Scope.Scope, managed.scope))
          .pipe(Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status)))
        managed.worker = attached
        return managed
      }

      const key = sessionKey(managed.accountId, sessionId)
      const inflight = pendingAttach.get(key)
      if (inflight) {
        return yield* Deferred.await(inflight)
      }

      yield* stateMgr.evictIdleRemoteSessions(managed.accountId, key)

      const attachDeferred = yield* Deferred.make<ManagedSession, SessionHubError>()
      pendingAttach.set(key, attachDeferred)

      const attachEffect: Effect.Effect<ManagedSession, SessionHubError> = backend
          .attach({
            accountId: managed.accountId,
            accountKind,
            sessionId,
            cwd: managed.snapshot.cwd,
            callbackUrl,
            readOnlyViewer: opts?.readOnlyAttach,
            afterDbEventId: managed.lastDbEventId,
            onEvent: (ev) => {
              managed.lastEventAtMs = Date.now()
              const prevTurnId = managed.currentTurnId
              const next = applyWorkerEvent(managed, ev)
              stateMgr.publish(managed, next)
              if (
                managed.worker?.persistEvents !== false &&
                managed.worker?.bridgePersists !== true
              ) {
                stateMgr.persistWorkerEvent(managed, ev)
              }
              if (
                ev.kind === "ended" &&
                backend.mode === "local_worker" &&
                prevTurnId.length > 0 &&
                managed.snapshot.cwd.length > 0
              ) {
                const acct = managed.accountId
                const sid = managed.snapshot.sessionId
                const tid = prevTurnId
                const cwd = managed.snapshot.cwd
                forkInSession(
                  managed,
                  Effect.tryPromise({
                    try: () =>
                      captureGitCheckpointAtRoot(cwd, {
                        threadId: sid,
                        turnId: tid,
                        source: "local"
                      }),
                    catch: (err) => (err instanceof Error ? err.message : String(err))
                  }).pipe(
                    Effect.flatMap((cap) => {
                      if (cap.status !== "ready" || cap.repos.length === 0) return Effect.void
                      return store.saveTurnGitCheckpoint(acct, tid, cap.ref, {
                        ref: cap.ref,
                        ...(cap.baselineRef !== undefined
                          ? { baselineRef: cap.baselineRef }
                          : {}),
                        capturedAtMs: cap.capturedAtMs,
                        status: "ready",
                        source: "local",
                        repos: cap.repos.map((r) => ({
                          dir: r.dir,
                          ref: r.ref,
                          commitSha: r.commitSha,
                          headSha: r.headSha,
                          branch: r.branch,
                          ...(r.fileCount !== undefined ? { fileCount: r.fileCount } : {}),
                          ...(r.additions !== undefined ? { additions: r.additions } : {}),
                          ...(r.deletions !== undefined ? { deletions: r.deletions } : {})
                        }))
                      })
                    })
                  )
                )
              }
              if (
                ev.kind === "ended" &&
                managed.goalState !== null &&
                managed.goalState.status === "active"
              ) {
                const lastAssistant = [...next.messages]
                  .reverse()
                  .find((m) => m.role === "assistant")
                const replyText =
                  (lastAssistant?.text && lastAssistant.text.trim().length > 0
                    ? lastAssistant.text
                    : ev.text) ?? ""
                const turnNum = lastAssistant?.turn ?? next.activeTurn
                managed.goalAuditChain = enqueueInSession(
                  managed,
                  managed.goalAuditChain,
                  recoveryAndGoals.executeGoalAuditForManaged(managed, {
                    finishedTurnId: prevTurnId,
                    finishedTurnNum: turnNum,
                    assistantReply: replyText,
                    endedEvent: ev,
                    autoReopen: true
                  })
                )
              } else {
                forkInSession(managed, turnCtx.syncProjectThreadEventEffect(managed, ev))
              }
              if (mobilePushOpt._tag === "Some") {
                const pushBase = {
                  accountId: managed.accountId,
                  conversationId: managed.sessionId,
                  ...(managed.snapshot.projectId ? { projectId: managed.snapshot.projectId } : {}),
                  ...(prevTurnId.length > 0 ? { turnId: prevTurnId } : {}),
                  threadTitle: managed.snapshot.title || managed.sessionId,
                  ...(managed.activeRuntimeId ? { runtimeId: managed.activeRuntimeId } : {}),
                  ...(managed.activeRuntimeLabel
                    ? { runtimeLabel: managed.activeRuntimeLabel }
                    : {}),
                  ...(managed.activeRuntimeKind
                    ? { runtimeKind: managed.activeRuntimeKind }
                    : {})
                }
                if (ev.kind === "permit") {
                  forkInSession(
                    managed,
                    notifyRuntimeSupervisionEvent(
                      mobilePushOpt.value,
                      ev.question
                        ? {
                            ...pushBase,
                            kind: "question",
                            ticket: ev.ticket,
                            question: ev.title || ev.command || "Input requested"
                          }
                        : {
                            ...pushBase,
                            kind: "approval",
                            ticket: ev.ticket,
                            title: ev.title || "Approval required",
                            ...(ev.command ? { command: ev.command } : {})
                          }
                    )
                  )
                } else if (ev.kind === "ended") {
                  const endedFailed =
                    ev.ending === "failed" ||
                    ev.ending === "bad_replies" ||
                    ev.ending === "no_capacity" ||
                    ev.ending === "usage_limit"
                  const endedCancelled =
                    ev.ending === "cancelled" || ev.ending === "stopped"
                  forkInSession(
                    managed,
                    notifyRuntimeSupervisionEvent(
                      mobilePushOpt.value,
                      endedFailed
                        ? {
                            ...pushBase,
                            kind: "failed",
                            error: ev.text || ev.ending
                          }
                        : endedCancelled
                          ? {
                              ...pushBase,
                              kind: "cancelled",
                              reason: ev.text || ev.ending
                            }
                          : {
                              ...pushBase,
                              kind: "completed",
                              summary: ev.text || "Turn completed"
                            }
                    )
                  )
                }
              }
              const shouldDeductInHub =
                ev.kind === "ended" &&
                creditLedgerOpt._tag === "Some" &&
                managed.accountId.trim().length > 0 &&
                isManagedProviderAccountId(managed.activeProviderAccountId) &&
                managed.worker?.bridgePersists !== true &&
                (creditLedgerOpt.value.mode !== "convex" ||
                  managed.worker?.persistEvents === false)
              if (shouldDeductInHub) {
                const outTok = Math.max(0, next.stats?.outputTokens ?? 0)
                const estInputTok = Math.max(
                  128,
                  Math.round(managed.snapshot.messages.length * 320 + outTok * 2)
                )
                const isCleanEnd =
                  ev.ending !== "failed" &&
                  ev.ending !== "bad_replies" &&
                  ev.ending !== "no_capacity" &&
                  ev.ending !== "usage_limit"
                if (outTok > 0 || (isCleanEnd && ev.text.trim().length > 0)) {
                  const rawEffModel = managed.snapshot.model || "google/gemini-4-neon"
                  const effModel = isCanonicalAgentQModelId(rawEffModel)
                    ? (process.env["OA_DEFAULT_MODEL"] ?? "").trim() || "google/gemini-4-neon"
                    : rawEffModel
                  const effOut = Math.max(outTok, Math.ceil(ev.text.length / 4))
                  const costMicros = computeInferenceCostMicros({
                    model: effModel,
                    inputTokens: estInputTok,
                    outputTokens: effOut
                  })
                  if (costMicros > 0) {
                    const billingTeamId =
                      managed.activeBillingTeamId && managed.activeBillingTeamId.trim().length > 0
                        ? managed.activeBillingTeamId.trim()
                        : managed.snapshot.teamId && managed.snapshot.teamId.trim().length > 0
                          ? managed.snapshot.teamId.trim()
                          : undefined
                    forkInSession(
                      managed,
                      creditLedgerOpt.value.deduct({
                        accountId: resolveBillingAccountId(managed.accountId, billingTeamId),
                        ...(billingTeamId
                          ? { teamId: billingTeamId, actorAccountId: managed.accountId }
                          : {}),
                        amountMicros: costMicros,
                        reason: `cloud_turn:${managed.sessionId}`,
                        model: effModel,
                        conversationId: managed.sessionId,
                        ...(managed.currentTurnId ? { turnId: managed.currentTurnId } : {}),
                        stopReason: ev.ending,
                        inputTokens: estInputTok,
                        outputTokens: effOut,
                        cachedTokens: 0
                      })
                    )
                  }
                }
              }
              if (
                ev.kind === "ended" &&
                providerAccountServiceOpt._tag === "Some" &&
                managed.activeProviderAccountId.length > 0 &&
                managed.activeProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
              ) {
                const isLimitOrErrorEnding =
                  ev.ending === "usage_limit" ||
                  ev.ending === "no_capacity" ||
                  ev.ending === "failed" ||
                  ev.ending === "bad_replies"
                const limit =
                  ev.usageLimit ??
                  (isLimitOrErrorEnding
                    ? classifyProviderUsageLimit({
                        ending: ev.ending,
                        text: ev.text,
                        cachedResetAtMs: ev.resetAtMs
                      })
                    : null)
                if (ev.ending === "usage_limit" || limit !== null) {
                  managed.activeProviderRateLimited = true
                  const resetAtMs = limit?.resetAtMs ?? ev.resetAtMs
                  forkInSession(
                    managed,
                    providerAccountServiceOpt.value.markAccountStatus(
                      managed.accountId,
                      managed.activeProviderAccountId,
                      {
                        status: "rate_limited",
                        statusDetail: ev.text || limit?.message || "Rate limit exceeded",
                        ...(resetAtMs !== undefined ? { resetAtMs } : {})
                      }
                    )
                  )
                } else if (ev.ending === "finished" && managed.activeProviderRateLimited) {
                  managed.activeProviderRateLimited = false
                  forkInSession(
                    managed,
                    providerAccountServiceOpt.value.markAccountStatus(
                      managed.accountId,
                      managed.activeProviderAccountId,
                      {
                        status: "connected",
                        clearStatusDetail: true,
                        clearResetAt: true
                      }
                    )
                  )
                }
              }
              if (
                ev.kind === "ended" &&
                ev.ending === "finished" &&
                (managed.goalState === null || managed.goalState.status !== "active") &&
                managed.queuedTurns.length > 0 &&
                !managed.drainingQueue
              ) {
                managed.persistChain = enqueueInSession(
                  managed,
                  managed.persistChain,
                  stateMgr.drainNextQueuedTurn(managed)
                )
              }
              if (
                ev.kind === "meta" &&
                ev.title.length > 0 &&
                managed.worker?.bridgePersists !== true
              ) {
                forkInSession(
                  managed,
                  store.updateConversationMeta(managed.accountId, sessionId, { title: ev.title })
                )
              }
            },
            onExit: (code, signal, stderr) => {
              const detachedWorker = managed.worker
              managed.worker = null
              const cur = managed.snapshot
              const wasRunning = cur.status === "running" || cur.status === "waiting_approval"
              const isCleanRemoteRecycle = backend.mode === "remote_sandbox" && code === 0
              const isStreamRollover =
                isCleanRemoteRecycle &&
                (stderr === "stream_rollover" ||
                  stderr === "sandbox_shutdown" ||
                  stderr === "max_stream_duration")

              if (
                isCleanRemoteRecycle &&
                (isStreamRollover || (wasRunning && detachedWorker?.bridgePersists === true))
              ) {
                if (managed.subscribers > 0 && managed.reconnectTimer === null) {
                  const scheduleReconnect = (attempt: number) => {
                    const delayMs =
                      attempt === 1
                        ? stderr === "sandbox_shutdown"
                          ? 800
                          : 250
                        : Math.min(4_000, 600 * attempt)
                    managed.reconnectTimer = setTimeout(() => {
                      managed.reconnectTimer = null
                      if (managed.subscribers === 0 || sessions.get(key) !== managed) return
                      forkInSession(
                        managed,
                        attachWorker(
                          managed.accountId,
                          managed.accountKind,
                          sessionId,
                          undefined,
                          managed.lastCallbackUrl
                        ).pipe(
                          Effect.catch(() =>
                            Effect.sync(() => {
                              if (
                                attempt < 4 &&
                                managed.subscribers > 0 &&
                                sessions.get(key) === managed
                              ) {
                                scheduleReconnect(attempt + 1)
                              }
                            })
                          )
                        )
                      )
                    }, delayMs)
                  }
                  scheduleReconnect(1)
                }
                return
              }

              const nowMs = Date.now()
              const messages = cur.messages.map((m) =>
                m.streaming
                  ? settleMessageActivity(m, {
                      ending: m.ending ?? "interrupted",
                      nowMs,
                      markUnfinishedInterrupted: true
                    })
                  : m
              )
              stateMgr.publish(managed, {
                ...cur,
                seq: cur.seq + 1,
                status: isCleanRemoteRecycle ? "ready" : code === 0 ? "exited" : "error",
                messages,
                pendingPermit: null,
                workerPid: null,
                lastError:
                  code === 0
                    ? wasRunning && isCleanRemoteRecycle
                      ? "Sandbox container restarted mid-turn — send your message again to continue."
                      : cur.lastError
                    : stderr || `worker exited (code=${String(code)}, signal=${String(signal)})`
              })
            }
          })
          .pipe(
            Effect.provideService(Scope.Scope, managed.scope),
            Effect.flatMap((worker) =>
              Effect.gen(function*() {
                managed.worker = worker
                if (worker.workerRunning === true) {
                  const cur = managed.snapshot
                  yield* stateMgr.publishEffect(managed, {
                    ...cur,
                    seq: cur.seq + 1,
                    status: cur.status === "waiting_approval" ? "waiting_approval" : "running",
                    lastError: null,
                    workerPid: worker.pid
                  })
                  return managed
                }

                const hasOrphanedStreaming = managed.snapshot.messages.some((m) => m.streaming)
                if (hasOrphanedStreaming && backend.mode === "remote_sandbox") {
                  const latestTurn = yield* store
                    .getLatestTurn(managed.accountId, sessionId)
                    .pipe(Effect.orElseSucceed(() => null))
                  const nowMs = Date.now()
                  const isActiveDirectCloudTurn =
                    latestTurn !== null &&
                    latestTurn.compute === "cloud" &&
                    latestTurn.state === TURN_STATE_RUNNING &&
                    !latestTurn.stopRequested &&
                    !isTurnActivityStale(latestTurn.updatedAtMs, { nowMs, maxIdleMs: 90_000 })
                  if (isActiveDirectCloudTurn) {
                    managed.worker = null
                    if (worker.detach !== undefined) {
                      yield* worker.detach().pipe(Effect.ignore)
                    }
                    return managed
                  }
                  if (
                    opts?.readOnlyAttach === true &&
                    latestTurn !== null &&
                    latestTurn.state === TURN_STATE_RUNNING &&
                    !latestTurn.stopRequested &&
                    nowMs >= latestTurn.updatedAtMs &&
                    nowMs - latestTurn.updatedAtMs < 5_000
                  ) {
                    return managed
                  }
                  const isLocalTurn =
                    latestTurn !== null &&
                    (latestTurn.compute === "local" || latestTurn.request.local === true)
                  if (isLocalTurn && latestTurn !== null) {
                    if (
                      latestTurn.state === TURN_STATE_RUNNING &&
                      !latestTurn.stopRequested &&
                      nowMs - latestTurn.updatedAtMs <= AUTO_RESUME_MAX_AGE_MS
                    ) {
                      return managed
                    }
                  }
                  const isFreshResumable =
                    !isLocalTurn &&
                    latestTurn !== null &&
                    latestTurn.state === TURN_STATE_RUNNING &&
                    !latestTurn.stopRequested &&
                    nowMs - latestTurn.updatedAtMs <= AUTO_RESUME_MAX_AGE_MS

                  if (isFreshResumable && latestTurn !== null) {
                    const outcome = yield* recoveryAndGoals
                      .recoverDurableTurn(latestTurn, "client_reconnect", {
                        callbackUrl: callbackUrl ?? managed.lastCallbackUrl,
                        attachedWorker: worker
                      })
                      .pipe(
                        Effect.orElseSucceed(() => ({
                          resumed: false,
                          reason: "error",
                          attempt: latestTurn.snapshot.resumeAttempts
                        }))
                      )
                    if (outcome.resumed || outcome.reason === "cooldown") {
                      const cur = managed.snapshot
                      yield* stateMgr.publishEffect(managed, {
                        ...cur,
                        seq: cur.seq + 1,
                        status: "running",
                        lastError: null,
                        workerPid: worker.pid
                      })
                      return managed
                    }
                  }

                  const ending = latestTurn?.stopRequested ? "stopped" : "interrupted"
                  const settleTimeMs = managed.lastEventAtMs > 0 ? managed.lastEventAtMs : nowMs
                  const orphanedTurnId = latestTurn?.id || managed.currentTurnId
                  if (orphanedTurnId.length > 0) {
                    yield* store
                      .appendEvent(managed.accountId, {
                        conversation: sessionId,
                        turn: orphanedTurnId,
                        event: {
                          kind: "cancelled",
                          text: "",
                          stopReason: ending,
                          createdAtMs: settleTimeMs
                        },
                        compute: "sandbox",
                        model: managed.snapshot.model,
                        sourceDevice: "control_plane",
                        workspace: managed.snapshot.cwd
                      })
                      .pipe(Effect.ignore)
                    yield* store
                      .updateTurnState(managed.accountId, orphanedTurnId, {
                        state: TURN_STATE_CANCELLED,
                        stopReason: ending,
                        updatedAtMs: settleTimeMs
                      })
                      .pipe(Effect.ignore)
                  }
                  const settledMessages = managed.snapshot.messages.map((m) =>
                    m.streaming
                      ? settleMessageActivity(m, {
                          ending,
                          nowMs: settleTimeMs,
                          markUnfinishedInterrupted: ending !== "stopped"
                        })
                      : m
                  )
                  yield* stateMgr.publishEffect(managed, {
                    ...managed.snapshot,
                    seq: managed.snapshot.seq + 1,
                    status: "ready",
                    messages: settledMessages,
                    pendingPermit: null,
                    lastError: null,
                    phase: null,
                    phaseDetail: null,
                    workerPid: worker.pid
                  })
                  return managed
                }

                const settleTimeMs = managed.lastEventAtMs > 0 ? managed.lastEventAtMs : Date.now()
                const settledMessages = managed.snapshot.messages.map((m) =>
                  m.streaming
                    ? settleMessageActivity(m, {
                        ending: m.ending ?? "interrupted",
                        nowMs: settleTimeMs,
                        markUnfinishedInterrupted: true
                      })
                    : m
                )
                yield* stateMgr.publishEffect(managed, {
                  ...managed.snapshot,
                  seq: managed.snapshot.seq + 1,
                  status: "ready",
                  messages: settledMessages,
                  pendingPermit: null,
                  lastError: null,
                  phase: null,
                  phaseDetail: null,
                  workerPid: worker.pid
                })
                return managed
              })
            ),
            Effect.catch((err: SandboxBridgeError) =>
              Effect.gen(function*() {
                const settleTimeMs = managed.lastEventAtMs > 0 ? managed.lastEventAtMs : Date.now()
                const settledMessages = managed.snapshot.messages.map((m) =>
                  m.streaming
                    ? settleMessageActivity(m, {
                        ending: m.ending ?? "interrupted",
                        nowMs: settleTimeMs,
                        markUnfinishedInterrupted: true
                      })
                    : m
                )
                yield* stateMgr.publishEffect(managed, {
                  ...managed.snapshot,
                  seq: managed.snapshot.seq + 1,
                  status: "error",
                  messages: settledMessages,
                  lastError: err.message,
                  phase: null,
                  phaseDetail: null
                })
                return yield* Effect.fail(new SessionHubError(err.message, err.status))
              })
            )
          )

      return yield* Effect.ensuring(
        Effect.gen(function*() {
          const exit = yield* Effect.exit(attachEffect)
          yield* Deferred.done(attachDeferred, exit)
          return yield* exit
        }),
        Effect.sync(() => {
          pendingAttach.delete(key)
        })
      )
    })

  const ensureAttachedOrDirect = Effect.fn("SessionWorkerSupervisor.ensureAttachedOrDirect")(
    function*(
      accountId: string,
      accountKind: "person" | "dev",
      sessionId: string,
      cwd?: string,
      opts?: {
        readonly callbackUrl?: string | undefined
        readonly preferDirectIfIdle?: boolean | undefined
      }
    ): Effect.fn.Return<
      {
        readonly managed: ManagedSession
        readonly worker: AttachedWorkerSession | null
        readonly useDirect: boolean
      },
      SessionHubError
    > {
      const managed = yield* stateMgr.ensureManaged(accountId, sessionId, cwd, {
        createIfMissing: true
      })
      yield* stateMgr.assertSessionWriteAccess(accountId, sessionId, managed)
      if (managed.worker !== null) {
        return { managed, worker: managed.worker, useDirect: false }
      }
      if (
        opts?.preferDirectIfIdle &&
        backend.mode === "remote_sandbox" &&
        backend.direct !== undefined &&
        managed.subscribers === 0
      ) {
        return { managed, worker: null, useDirect: true }
      }
      const attached = yield* attachWorker(
        accountId,
        accountKind,
        sessionId,
        cwd,
        opts?.callbackUrl
      ).pipe(
        Effect.catch((err) => {
          if (
            backend.direct !== undefined &&
            (err.status === 429 ||
              err.status === 502 ||
              err.status === 503 ||
              err.status === 504)
          ) {
            return Effect.logWarning(
              `[session-hub] attachWorker falling back to direct dispatch session=${sessionId} status=${err.status}: ${err.message}`
            ).pipe(Effect.as(managed))
          }
          return Effect.fail(err)
        })
      )
      if (attached.worker !== null) {
        return { managed: attached, worker: attached.worker, useDirect: false }
      }
      if (backend.direct !== undefined) {
        return { managed: attached, worker: null, useDirect: true }
      }
      return yield* Effect.fail(new SessionHubError("Worker session is not attached", 503))
    }
  )

  return {
    attachWorker,
    ensureAttachedOrDirect
  }
}

export type SessionWorkerSupervisor = ReturnType<typeof createSessionWorkerSupervisor>
