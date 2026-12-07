import { Effect } from "effect"
import { markInFlightToolsInterruptedForResume } from "@openagentsinc/shared/activity-fold.ts"
import {
  buildRecallHistory,
  foldCloudEventsToSnapshot,
  makeTurnId
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  applyGoalVerificationReport,
  beginGoalAudit,
  buildGoalReopenPrompt,
  createGoalState,
  encodeGoalVerificationReceiptForTurnEvent,
  evaluateGoalContinuation,
  normalizeGoalSpec,
  type GoalLifecycleState,
  type GoalSpec,
  type GoalSpecInput,
  type GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import { isProviderHarness, type ProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  AUTO_RESUME_COOLDOWN_MS,
  AUTO_RESUME_MAX_AGE_MS,
  buildContinuationPrompt,
  MAX_AUTO_RESUME_ATTEMPTS,
  summarizeInterruptedTurnEvents,
  TURN_STATE_FAILED,
  type DurableTurnRecord
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  appendExtraPinnedContext,
  formatPinnedMemoryContext,
  formatPinnedProjectContext,
  MAX_PINNED_CONTEXT_BYTES,
  type WorkerEvent
} from "@openagentsinc/shared/wire.ts"
import type { AttachedWorkerSession } from "../SandboxBridge.ts"
import { type EventStoreError, loadAllConversationEvents } from "../SessionEventStore.ts"
import {
  type ManagedSession,
  type RecoverTurnsSummary,
  resolveAccount,
  type SessionContext,
  type SessionHubDeps,
  SessionHubError,
  sessionKey
} from "./sessionHubTypes.ts"
import type { SessionStateManager } from "./sessionStateManager.ts"
import type { SessionTurnContextHelpers } from "./sessionTurnContext.ts"

export const createSessionRecoveryAndGoals = (
  deps: SessionHubDeps,
  turnCtx: SessionTurnContextHelpers,
  stateMgr: SessionStateManager
) => {
  const {
    store,
    backend,
    teamProjectStore,
    projectWorkspaceStore,
    goalVerifier,
    sessions,
    callbacks
  } = deps

  const recoverDurableTurn = (
    turn: DurableTurnRecord,
    reason: string,
    opts?: {
      readonly callbackUrl?: string | undefined
      readonly nowMs?: number | undefined
      readonly cooldownMs?: number | undefined
      readonly attachedWorker?: AttachedWorkerSession | undefined
    }
  ): Effect.Effect<
    { readonly resumed: boolean; readonly reason: string; readonly attempt: number },
    SessionHubError
  > =>
    Effect.gen(function*() {
      if (turn.compute === "local" || turn.request.local === true) {
        return { resumed: false, reason: "local_compute", attempt: turn.snapshot.resumeAttempts }
      }
      const nowCheckMs = opts?.nowMs ?? Date.now()
      if (
        turn.compute === "cloud" &&
        nowCheckMs >= turn.updatedAtMs &&
        nowCheckMs - turn.updatedAtMs < 90_000
      ) {
        return { resumed: false, reason: "cooldown", attempt: turn.snapshot.resumeAttempts }
      }
      if (
        backend.mode !== "remote_sandbox" ||
        (backend.direct === undefined && opts?.attachedWorker === undefined)
      ) {
        return {
          resumed: false,
          reason: "backend_not_remote",
          attempt: turn.snapshot.resumeAttempts
        }
      }
      const claim = yield* store
        .claimTurnForResume(turn.account, turn.id, {
          reason,
          nowMs: opts?.nowMs,
          maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
          cooldownMs: opts?.cooldownMs ?? AUTO_RESUME_COOLDOWN_MS
        })
        .pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))

      if (!claim.claimed || claim.turn === null) {
        return { resumed: false, reason: claim.reason, attempt: claim.attempt }
      }

      const claimedTurn = claim.turn
      const persistedEvents = yield* loadAllConversationEvents(
        store,
        claimedTurn.account,
        claimedTurn.conversation
      ).pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))

      const priorEvents = persistedEvents.filter((ev) => ev.turn !== claimedTurn.id)
      const priorSnap = foldCloudEventsToSnapshot(claimedTurn.conversation, null, priorEvents)
      const recall = buildRecallHistory(priorSnap.messages)
      const summary = summarizeInterruptedTurnEvents(persistedEvents, claimedTurn.id)

      const resumeConvMeta = yield* store
        .getConversation(claimedTurn.account, claimedTurn.conversation)
        .pipe(Effect.orElseSucceed(() => null))
      const resumeProject =
        resumeConvMeta?.projectId && teamProjectStore._tag === "Some"
          ? yield* teamProjectStore.value
              .getProject(claimedTurn.account, resumeConvMeta.projectId)
              .pipe(Effect.orElseSucceed(() => null))
          : null
      const resumeTeamId = resumeProject?.teamId ?? resumeConvMeta?.teamId ?? undefined
      const resumeMemory = yield* turnCtx.resolvePinnedMemoryContext({
        accountId: claimedTurn.account,
        ...(resumeProject !== null ? { projectId: resumeProject.id } : {}),
        ...(resumeTeamId ? { teamId: resumeTeamId } : {}),
        query: claimedTurn.request.task,
        memoryProxyAvailable: backend.mode === "remote_sandbox"
      })
      let resumePinned = ""
      if (resumeProject !== null) {
        const wsBundle =
          projectWorkspaceStore._tag === "Some"
            ? yield* projectWorkspaceStore.value
                .getWorkspace(claimedTurn.account, resumeProject.id)
                .pipe(Effect.orElseSucceed(() => null))
            : null
        const liveMcp = yield* turnCtx.resolveLiveProjectMcpContext(
          claimedTurn.account,
          resumeProject.id,
          wsBundle?.connectors ?? []
        )
        resumePinned = formatPinnedProjectContext({
          projectName: resumeProject.name,
          goal: resumeProject.goal,
          instructions: resumeProject.instructions,
          memoryDoc: resumeProject.memoryDoc,
          ...(resumeMemory !== undefined ? { memory: resumeMemory } : {}),
          libraryItems: wsBundle?.libraryItems,
          liveConnectors: liveMcp.liveConnectors,
          mcpProxyAvailable: liveMcp.mcpProxyAvailable,
          ...(claimedTurn.request.extraPinnedContext !== undefined
            ? { extraContext: claimedTurn.request.extraPinnedContext }
            : {})
        })
      } else if (resumeMemory !== undefined) {
        resumePinned = appendExtraPinnedContext(
          formatPinnedMemoryContext({
            ...resumeMemory,
            maxBytes: MAX_PINNED_CONTEXT_BYTES
          }),
          claimedTurn.request.extraPinnedContext,
          MAX_PINNED_CONTEXT_BYTES
        )
      } else if (claimedTurn.request.extraPinnedContext !== undefined) {
        resumePinned = appendExtraPinnedContext(
          "",
          claimedTurn.request.extraPinnedContext,
          MAX_PINNED_CONTEXT_BYTES
        )
      }

      const continuationPrompt = buildContinuationPrompt({
        originalTask: claimedTurn.request.task,
        summary,
        attempt: claim.attempt,
        maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
        checkpoint: claimedTurn.snapshot.workspace,
        reason
      })

      const gitAuth = yield* turnCtx.resolveStoredGitAuth(claimedTurn.account)
      const effectiveCallbackUrl = opts?.callbackUrl || claimedTurn.request.callbackUrl
      const resumeProviderAccountId =
        claimedTurn.request.providerAccountId?.trim() || MANAGED_PROVIDER_ACCOUNT_ID
      const resumeHarness: ProviderHarness = isProviderHarness(claimedTurn.request.harness)
        ? claimedTurn.request.harness
        : "oa-worker"
      const resumeProviderExecution = yield* turnCtx
        .resolveProviderExecutionForTurn({
          accountId: claimedTurn.account,
          providerAccountId: resumeProviderAccountId,
          harness: resumeHarness,
          target: "cloud",
          callbackUrl: effectiveCallbackUrl
        })
        .pipe(Effect.orElseSucceed(() => undefined))

      const taskPayload = {
        task: continuationPrompt,
        session: claimedTurn.conversation,
        cwd: claimedTurn.request.cwd || claimedTurn.workspace,
        accountId: claimedTurn.account,
        ...(resumeProject !== null ? { projectId: resumeProject.id } : {}),
        turnId: claimedTurn.id,
        callbackUrl: effectiveCallbackUrl,
        gated: claimedTurn.request.gated ?? false,
        local: claimedTurn.request.local,
        model: claimedTurn.request.model || claimedTurn.model || undefined,
        effort: claimedTurn.request.effort,
        mode: claimedTurn.request.mode ?? "auto",
        ...(resumeProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
          ? { providerAccountId: resumeProviderAccountId }
          : {}),
        ...(resumeHarness !== "oa-worker" ? { harness: resumeHarness } : {}),
        ...(resumeProviderExecution !== undefined
          ? { providerExecution: resumeProviderExecution }
          : {}),
        repos: claimedTurn.request.repos
          ? claimedTurn.request.repos.map((r) => ({
              slug: r.slug,
              ref: r.ref ?? "main",
              ...(r.dir !== undefined ? { dir: r.dir } : {})
            }))
          : undefined,
        setupCommand: claimedTurn.request.setupCommand,
        gitAuth,
        recall: recall.length > 0 ? recall : undefined,
        ...(resumePinned.length > 0 ? { pinned: resumePinned } : {}),
        resume: true,
        workspaceCheckpoint: claimedTurn.snapshot.workspace,
        ...(summary.sideEffects.entries.length > 0
          ? { sideEffectLedger: summary.sideEffects.entries }
          : {})
      }

      const dispatchRes = yield* (
        backend.direct !== undefined
          ? backend.direct.sendTask(claimedTurn.conversation, taskPayload)
          : opts!.attachedWorker!.sendTask(taskPayload)
      ).pipe(Effect.result)

      if (dispatchRes._tag === "Failure") {
        if (claim.attempt >= MAX_AUTO_RESUME_ATTEMPTS) {
          yield* store
            .updateTurnState(claimedTurn.account, claimedTurn.id, {
              state: TURN_STATE_FAILED,
              stopReason: "interrupted",
              error: dispatchRes.failure.message
            })
            .pipe(Effect.ignore)
        }
        return {
          resumed: false,
          reason: `dispatch_failed:${dispatchRes.failure.message}`,
          attempt: claim.attempt
        }
      }

      const managed = sessions.get(sessionKey(claimedTurn.account, claimedTurn.conversation))
      if (managed) {
        const nowMs = Date.now()
        const messages = managed.snapshot.messages.map((m) =>
          m.streaming ? markInFlightToolsInterruptedForResume(m, nowMs) : m
        )
        stateMgr.publish(managed, {
          ...managed.snapshot,
          seq: managed.snapshot.seq + 1,
          status: "running",
          messages,
          pendingPermit: null,
          lastError: null
        })
      }

      return { resumed: true, reason: "resumed", attempt: claim.attempt }
    })

  const recoverActiveTurns = (opts?: {
    readonly reason?: string | undefined
    readonly callbackUrl?: string | undefined
    readonly nowMs?: number | undefined
  }): Effect.Effect<RecoverTurnsSummary, SessionHubError> =>
    Effect.gen(function*() {
      const candidates = yield* store
        .listRecoverableTurns({
          nowMs: opts?.nowMs,
          maxAgeMs: AUTO_RESUME_MAX_AGE_MS,
          maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
          limit: 32
        })
        .pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))
      const recovered: Array<{
        readonly conversation: string
        readonly turn: string
        readonly attempt: number
      }> = []
      const skipped: Array<{
        readonly conversation: string
        readonly turn: string
        readonly reason: string
      }> = []
      const reason = opts?.reason || "bridge_startup"
      for (const turn of candidates) {
        const out = yield* recoverDurableTurn(turn, reason, {
          callbackUrl: opts?.callbackUrl,
          nowMs: opts?.nowMs
        }).pipe(
          Effect.orElseSucceed((err) => ({
            resumed: false,
            reason: err.message,
            attempt: turn.snapshot.resumeAttempts
          }))
        )
        if (out.resumed) {
          recovered.push({
            conversation: turn.conversation,
            turn: turn.id,
            attempt: out.attempt
          })
        } else {
          skipped.push({
            conversation: turn.conversation,
            turn: turn.id,
            reason: out.reason
          })
        }
      }
      return { recovered, skipped }
    })

  const attachVerificationToManaged = (
    managed: ManagedSession,
    turnNum: number,
    report: GoalVerificationReport
  ) => {
    const cur = managed.snapshot
    const nextMessages = [...cur.messages]
    let attached = false
    for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
      const candidate = nextMessages[i]!
      if (candidate.role === "assistant" && candidate.turn === turnNum) {
        nextMessages[i] = { ...candidate, verification: report }
        attached = true
        break
      }
    }
    if (!attached) {
      for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
        const candidate = nextMessages[i]!
        if (candidate.role === "assistant") {
          nextMessages[i] = { ...candidate, verification: report }
          attached = true
          break
        }
      }
    }
    if (attached) {
      stateMgr.publish(managed, {
        ...cur,
        seq: cur.seq + 1,
        messages: nextMessages
      })
    }
  }

  const executeGoalAuditForManaged = (
    managed: ManagedSession,
    opts: {
      readonly finishedTurnId: string
      readonly finishedTurnNum: number
      readonly assistantReply: string
      readonly endedEvent?: Extract<WorkerEvent, { readonly kind: "ended" }> | undefined
      readonly overrideSpec?: GoalSpec | undefined
      readonly cwd?: string | undefined
      readonly spentUsd?: number | undefined
      readonly requireStageB?: boolean | undefined
      readonly autoReopen?: boolean | undefined
    }
  ): Effect.Effect<
    { readonly state: GoalLifecycleState; readonly report: GoalVerificationReport } | null
  > =>
    Effect.gen(function*() {
      yield* Effect.promise(() => managed.persistChain.catch(() => undefined))

      let curGoal = managed.goalState
      if (opts.overrideSpec !== undefined) {
        if (curGoal === null || curGoal.spec.goalId !== opts.overrideSpec.goalId) {
          curGoal = createGoalState(opts.overrideSpec)
        } else {
          curGoal = { ...curGoal, spec: opts.overrideSpec }
        }
        managed.goalState = curGoal
      }
      if (curGoal === null) return null

      const endedEv = opts.endedEvent
      const reply = opts.assistantReply

      if (endedEv) {
        if (endedEv.ending === "stopped" || endedEv.ending === "cancelled") {
          managed.goalState = {
            ...curGoal,
            status: "blocked",
            reason: "Stopped by user before verification.",
            updatedAt: Date.now()
          }
          turnCtx.syncProjectThreadEvent(managed, endedEv)
          return null
        }
        if (
          endedEv.ending === "failed" ||
          endedEv.ending === "bad_replies" ||
          endedEv.ending === "no_capacity" ||
          endedEv.ending === "usage_limit"
        ) {
          managed.goalState = {
            ...curGoal,
            status: "failed",
            reason: endedEv.text || endedEv.ending,
            updatedAt: Date.now()
          }
          turnCtx.syncProjectThreadEvent(managed, endedEv)
          return null
        }
      }

      if (reply.includes("[GOAL_IMPOSSIBLE]") || reply.includes("[GOAL_FAILED]")) {
        managed.goalState = {
          ...curGoal,
          status: "failed",
          reason: "Worker reported goal failed/infeasible.",
          updatedAt: Date.now()
        }
        if (endedEv) turnCtx.syncProjectThreadEvent(managed, endedEv)
        return null
      }

      if (reply.includes("[GOAL_BLOCKED]") || endedEv?.ending === "asked") {
        managed.goalState = {
          ...curGoal,
          status: "blocked",
          reason: "Goal blocked waiting for user input.",
          updatedAt: Date.now()
        }
        if (endedEv) turnCtx.syncProjectThreadEvent(managed, endedEv)
        return null
      }

      const auditingState = beginGoalAudit(curGoal)
      managed.goalState = auditingState

      const turnEvents = yield* loadAllConversationEvents(
        store,
        managed.accountId,
        managed.sessionId
      ).pipe(Effect.orElseSucceed(() => []))

      const nextIteration = auditingState.iteration + 1
      const effectiveCwd = (opts.cwd ?? managed.snapshot.cwd ?? auditingState.spec.cwd ?? "").trim()
      const rawReport = yield* goalVerifier.verify({
        spec: auditingState.spec,
        iteration: nextIteration,
        cwd: effectiveCwd || undefined,
        turnId: opts.finishedTurnId || undefined,
        assistantReply: reply,
        turnEvents,
        spentUsd: opts.spentUsd ?? auditingState.spentUsd,
        turnsUsed: auditingState.turnsUsed,
        ...(opts.requireStageB !== undefined ? { requireStageB: opts.requireStageB } : {})
      })

      const nextState = applyGoalVerificationReport(auditingState, rawReport, {
        spentUsd: opts.spentUsd ?? auditingState.spentUsd,
        turnsUsed: auditingState.turnsUsed
      })
      const finalReport: GoalVerificationReport = nextState.lastReport ?? {
        ...rawReport,
        status: nextState.status
      }
      managed.goalState = nextState

      const appendedReceipt = yield* store
        .appendEvent(managed.accountId, {
          conversation: managed.sessionId,
          turn: opts.finishedTurnId || managed.currentTurnId || makeTurnId(),
          event: encodeGoalVerificationReceiptForTurnEvent(finalReport),
          compute: managed.worker?.mode === "local_worker" ? "local" : "sandbox",
          model: managed.snapshot.model,
          costMsat: 0,
          sourceDevice: "control_plane",
          workspace: effectiveCwd
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (appendedReceipt && appendedReceipt.eventId > managed.lastDbEventId) {
        managed.lastDbEventId = appendedReceipt.eventId
        managed.lastEventAtMs = appendedReceipt.createdAtMs
      }

      attachVerificationToManaged(managed, opts.finishedTurnNum, finalReport)

      if (endedEv) {
        turnCtx.syncProjectThreadEvent(managed, endedEv, {
          verificationReport: finalReport,
          goalSpec: nextState.spec
        })
      }

      const contGuard = evaluateGoalContinuation({
        goalStatus: nextState.status,
        goalOwnerSessionId: managed.sessionId,
        activeSessionId: managed.snapshot.sessionId || managed.sessionId,
        hasBlockingPendingToolCalls: managed.snapshot.status === "waiting_approval",
        hasPendingApprovals: managed.snapshot.pendingPermit !== null,
        requireVerifySubagentReceipt: false
      })
      if (
        opts.autoReopen !== false &&
        (contGuard.action === "continue_goal" || contGuard.action === "complete_verified") &&
        nextState.status === "active" &&
        callbacks.startTurn !== null
      ) {
        const reopenPrompt = buildGoalReopenPrompt(nextState.spec, finalReport)
        yield* callbacks
          .startTurn(
            managed.sessionId,
            {
              task: reopenPrompt,
              ...(effectiveCwd.length > 0 ? { cwd: effectiveCwd } : {}),
              ...(managed.snapshot.projectId ? { projectId: managed.snapshot.projectId } : {}),
              ...(managed.snapshot.model ? { model: managed.snapshot.model } : {}),
              goalSpec: nextState.spec
            },
            {
              accountId: managed.accountId,
              accountKind: managed.accountKind,
              callbackUrl: managed.lastCallbackUrl
            }
          )
          .pipe(Effect.ignore)
      }

      return { state: nextState, report: finalReport }
    })

  const getGoalState = (sessionId: string, ctx?: SessionContext | undefined) =>
    Effect.gen(function*() {
      const accountId = resolveAccount(ctx)
      const managed = yield* stateMgr.ensureManaged(accountId, sessionId)
      yield* Effect.promise(() => managed.goalAuditChain.catch(() => undefined))
      return managed.goalState
    })

  const verifyGoalTurn = (
    sessionId: string,
    opts?: {
      readonly spec?: GoalSpecInput | undefined
      readonly assistantReply?: string | undefined
      readonly turnId?: string | undefined
      readonly cwd?: string | undefined
      readonly spentUsd?: number | undefined
      readonly requireStageB?: boolean | undefined
    },
    ctx?: SessionContext | undefined
  ) =>
    Effect.gen(function*() {
      const accountId = resolveAccount(ctx)
      const managed = yield* stateMgr.ensureManaged(accountId, sessionId, opts?.cwd, {
        createIfMissing: true
      })
      const overrideSpec = opts?.spec
        ? normalizeGoalSpec(opts.spec, {
            ...(managed.snapshot.projectId ? { projectId: managed.snapshot.projectId } : {}),
            ...(opts.cwd || managed.snapshot.cwd
              ? { cwd: opts.cwd || managed.snapshot.cwd }
              : {})
          })
        : undefined
      if (overrideSpec === undefined && managed.goalState === null) {
        return yield* Effect.fail(
          new SessionHubError("No active goal configured for this session.", 400)
        )
      }
      const lastAssistant = [...managed.snapshot.messages]
        .reverse()
        .find((m) => m.role === "assistant")
      const replyText = opts?.assistantReply ?? lastAssistant?.text ?? ""
      const result = yield* executeGoalAuditForManaged(managed, {
        finishedTurnId: opts?.turnId ?? managed.currentTurnId,
        finishedTurnNum: lastAssistant?.turn ?? managed.snapshot.activeTurn,
        assistantReply: replyText,
        overrideSpec,
        cwd: opts?.cwd,
        spentUsd: opts?.spentUsd,
        requireStageB: opts?.requireStageB,
        autoReopen: false
      })
      if (result === null) {
        return yield* Effect.fail(
          new SessionHubError("Goal verification did not produce a report.", 409)
        )
      }
      return result
    })

  return {
    recoverDurableTurn,
    recoverActiveTurns,
    attachVerificationToManaged,
    executeGoalAuditForManaged,
    getGoalState,
    verifyGoalTurn
  }
}

export type SessionRecoveryAndGoals = ReturnType<typeof createSessionRecoveryAndGoals>
