import { Effect, Scope } from "effect"
import { settleMessageActivity } from "@openagentsinc/shared/activity-fold.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  computeInferenceCostMicros,
  isManagedProviderAccountId
} from "@openagentsinc/shared/credits.ts"
import { encodeFireLoopHaltCloudEvent } from "@openagentsinc/shared/hybrid-offload.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import { classifyProviderUsageLimit } from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  AUTO_RESUME_MAX_AGE_MS,
  TURN_STATE_CANCELLED,
  TURN_STATE_RUNNING
} from "@openagentsinc/shared/turn-recovery.ts"
import { captureGitCheckpointAtRoot } from "../../sandbox/workspace.ts"
import { workerEventToFireLoopEvent } from "../FireLoopMonitor.ts"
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
import type { SessionStateManager } from "./sessionStateManager.ts"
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
    fireLoopMonitor,
    sessions,
    pendingAttach
  } = deps

  const attachWorker = (
    accountId: string,
    accountKind: "person" | "dev",
    sessionId: string,
    requestedCwd?: string,
    callbackUrl?: string,
    opts?: { readonly readOnlyAttach?: boolean | undefined }
  ): Effect.Effect<ManagedSession, SessionHubError> =>
    Effect.gen(function*() {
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
        return yield* Effect.tryPromise({
          try: () => inflight,
          catch: (e) =>
            e instanceof SessionHubError
              ? e
              : new SessionHubError(`Session attach failed: ${String(e)}`)
        })
      }

      yield* stateMgr.evictIdleRemoteSessions(managed.accountId, key)

      // arch-allow-effect-run: single-flight attachPromise shared across concurrent attach callers
      const attachPromise = Effect.runPromise(
        backend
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
              const activeFireLoopTurnId = managed.currentTurnId || prevTurnId || "default"
              const fireLoopRunKey = `session:${managed.accountId}:${managed.sessionId}:${activeFireLoopTurnId}`
              if (ev.kind === "turn") {
                managed.fireLoopHaltedTurnId = null
                managed.lastFireLoopVerdict = null
                fireLoopMonitor.resetRunSync(fireLoopRunKey)
              } else if (ev.kind === "ended") {
                fireLoopMonitor.resetRunSync(fireLoopRunKey)
              } else if (managed.fireLoopHaltedTurnId !== activeFireLoopTurnId) {
                const flEv = workerEventToFireLoopEvent(ev, managed.lastEventAtMs)
                if (flEv !== null) {
                  const verdict = fireLoopMonitor.recordEventSync(fireLoopRunKey, flEv, {
                    accountId: managed.accountId
                  })
                  if (verdict.shouldHalt) {
                    managed.fireLoopHaltedTurnId = activeFireLoopTurnId
                    managed.lastFireLoopVerdict = verdict
                    const haltNowMs = Date.now()
                    const haltTurnId = managed.currentTurnId || prevTurnId || makeTurnId()
                    const compute =
                      managed.worker?.mode === "local_worker" ? "local" : "sandbox"
                    const haltedMessages = managed.snapshot.messages.map((m) =>
                      m.streaming
                        ? settleMessageActivity(m, {
                            ending: "fire_loop_halt",
                            nowMs: haltNowMs,
                            markUnfinishedInterrupted: false
                          })
                        : m
                    )
                    stateMgr.publish(managed, {
                      ...managed.snapshot,
                      seq: managed.snapshot.seq + 1,
                      status: "ready",
                      messages: haltedMessages,
                      pendingPermit: null,
                      lastError: verdict.summary,
                      phase: null,
                      phaseDetail: null
                    })
                    if (managed.worker) {
                      void Effect.runPromise(
                        managed.worker.sendStop({ interrupt: true }).pipe(Effect.ignore)
                      )
                    }
                    const acctId = managed.accountId
                    const sid = managed.sessionId
                    const modelName = managed.snapshot.model
                    const cwdVal = managed.snapshot.cwd
                    managed.persistChain = managed.persistChain.then(() =>
                      Effect.runPromise(
                        Effect.gen(function*() {
                          yield* store
                            .markTurnStopRequested(acctId, sid, haltTurnId)
                            .pipe(Effect.ignore)
                          yield* store
                            .appendEvent(acctId, {
                              conversation: sid,
                              turn: haltTurnId,
                              event: encodeFireLoopHaltCloudEvent(verdict, {
                                createdAtMs: haltNowMs
                              }),
                              compute,
                              model: modelName,
                              costMsat: 0,
                              sourceDevice: "control_plane",
                              workspace: cwdVal
                            })
                            .pipe(Effect.ignore)
                          yield* store
                            .updateTurnState(acctId, haltTurnId, {
                              state: TURN_STATE_CANCELLED,
                              stopReason: "fire_loop_halt",
                              updatedAtMs: haltNowMs
                            })
                            .pipe(Effect.ignore)
                        })
                      )
                    )
                    if (mobilePushOpt._tag === "Some") {
                      void Effect.runPromise(
                        mobilePushOpt.value
                          .notifyStateTransition({
                            accountId: acctId,
                            conversationId: sid,
                            ...(managed.snapshot.projectId
                              ? { projectId: managed.snapshot.projectId }
                              : {}),
                            turnId: haltTurnId,
                            threadTitle: managed.snapshot.title || sid,
                            triggerKind: "turn_failed",
                            detail: `Fire Loop halted run: ${verdict.rootCause} · ${verdict.suggestedNextStep}`.slice(
                              0,
                              240
                            ),
                            discriminator: `fire_loop_halt:${haltTurnId}:${verdict.triggerKind ?? "halt"}`
                          })
                          .pipe(Effect.ignore)
                      )
                    }
                  }
                }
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
                void captureGitCheckpointAtRoot(cwd, {
                  threadId: sid,
                  turnId: tid,
                  source: "local"
                })
                  .then((cap) => {
                    if (cap.status !== "ready" || cap.repos.length === 0) return
                    return Effect.runPromise(
                      store
                        .saveTurnGitCheckpoint(acct, tid, cap.ref, {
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
                        .pipe(Effect.ignore)
                    )
                  })
                  .catch(() => undefined)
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
                managed.goalAuditChain = managed.goalAuditChain.then(() =>
                  Effect.runPromise(
                    recoveryAndGoals
                      .executeGoalAuditForManaged(managed, {
                        finishedTurnId: prevTurnId,
                        finishedTurnNum: turnNum,
                        assistantReply: replyText,
                        endedEvent: ev,
                        autoReopen: true
                      })
                      .pipe(Effect.ignore)
                  )
                )
              } else {
                turnCtx.syncProjectThreadEvent(managed, ev)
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
                  void Effect.runPromise(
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
                    ).pipe(Effect.ignore)
                  )
                } else if (ev.kind === "ended") {
                  const endedFailed =
                    ev.ending === "failed" ||
                    ev.ending === "bad_replies" ||
                    ev.ending === "no_capacity" ||
                    ev.ending === "usage_limit"
                  const endedCancelled =
                    ev.ending === "cancelled" || ev.ending === "stopped"
                  void Effect.runPromise(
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
                    ).pipe(Effect.ignore)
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
                  const effModel = managed.snapshot.model || "google/gemini-4-neon"
                  const effOut = Math.max(outTok, Math.ceil(ev.text.length / 4))
                  const costMicros = computeInferenceCostMicros({
                    model: effModel,
                    inputTokens: estInputTok,
                    outputTokens: effOut
                  })
                  if (costMicros > 0) {
                    void Effect.runPromise(
                      creditLedgerOpt.value
                        .deduct({
                          accountId: managed.accountId,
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
                        .pipe(Effect.ignore)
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
                  void Effect.runPromise(
                    providerAccountServiceOpt.value
                      .markAccountStatus(managed.accountId, managed.activeProviderAccountId, {
                        status: "rate_limited",
                        statusDetail: ev.text || limit?.message || "Rate limit exceeded",
                        ...(resetAtMs !== undefined ? { resetAtMs } : {})
                      })
                      .pipe(Effect.ignore)
                  )
                } else if (ev.ending === "finished" && managed.activeProviderRateLimited) {
                  managed.activeProviderRateLimited = false
                  void Effect.runPromise(
                    providerAccountServiceOpt.value
                      .markAccountStatus(managed.accountId, managed.activeProviderAccountId, {
                        status: "connected",
                        clearStatusDetail: true,
                        clearResetAt: true
                      })
                      .pipe(Effect.ignore)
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
                managed.persistChain = managed.persistChain.then(() =>
                  Effect.runPromise(stateMgr.drainNextQueuedTurn(managed).pipe(Effect.ignore))
                )
              }
              if (
                ev.kind === "meta" &&
                ev.title.length > 0 &&
                managed.worker?.bridgePersists !== true
              ) {
                void Effect.runPromise(
                  store
                    .updateConversationMeta(managed.accountId, sessionId, { title: ev.title })
                    .pipe(Effect.ignore)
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
                      void Effect.runPromise(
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
                  stateMgr.publish(managed, {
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
                      stateMgr.publish(managed, {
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
                  stateMgr.publish(managed, {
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
                stateMgr.publish(managed, {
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
            Effect.mapError((err: SandboxBridgeError) => {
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
              stateMgr.publish(managed, {
                ...managed.snapshot,
                seq: managed.snapshot.seq + 1,
                status: "error",
                messages: settledMessages,
                lastError: err.message,
                phase: null,
                phaseDetail: null
              })
              return new SessionHubError(err.message, err.status)
            })
          )
      )

      pendingAttach.set(key, attachPromise)
      try {
        return yield* Effect.tryPromise({
          try: () => attachPromise,
          catch: (e) =>
            e instanceof SessionHubError
              ? e
              : new SessionHubError(`Session attach failed: ${String(e)}`)
        })
      } finally {
        pendingAttach.delete(key)
      }
    })

  const ensureAttachedOrDirect = (
    accountId: string,
    accountKind: "person" | "dev",
    sessionId: string,
    cwd?: string,
    opts?: {
      readonly callbackUrl?: string | undefined
      readonly preferDirectIfIdle?: boolean | undefined
    }
  ): Effect.Effect<
    {
      readonly managed: ManagedSession
      readonly worker: AttachedWorkerSession | null
      readonly useDirect: boolean
    },
    SessionHubError
  > =>
    Effect.gen(function*() {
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
          if (err.status === 429 && backend.direct !== undefined) {
            return Effect.succeed(managed)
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
    })

  return {
    attachWorker,
    ensureAttachedOrDirect
  }
}

export type SessionWorkerSupervisor = ReturnType<typeof createSessionWorkerSupervisor>
