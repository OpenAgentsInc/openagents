import { Effect, Exit, Layer, ManagedRuntime, PubSub, Scope } from "effect"
import type {
  EditQueuedTurnRequest,
  EnqueueTurnRequest,
  StartTurnRequest
} from "@openagentsinc/shared/api.ts"
import {
  foldCloudEventsToSnapshot,
  makeTurnId,
  SB_MAX_PER_ACCT,
  workerEventToCloudEventInput,
  type ConversationSummary
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildTaskWithComposerContext,
  encodeQueuedTurnsToolArgs,
  QUEUED_TURNS_TOOL_NAME,
  stripFileAttachmentExtractedTextForEvent
} from "@openagentsinc/shared/composer.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import { isProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import { canWriteTeamRole } from "@openagentsinc/shared/teams-projects.ts"
import {
  isTurnActivityStale,
  TURN_STATE_CANCELLED
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  sanitizeImageAttachments,
  type FileAttachmentRef,
  type QueuedTurnItem,
  type SessionSnapshot,
  type WorkerEvent
} from "@openagentsinc/shared/wire.ts"
import { type EventStoreError, loadAllConversationEvents } from "../SessionEventStore.ts"
import { defaultCwd } from "./sessionEventReducer.ts"
import {
  type ManagedSession,
  resolveAccount,
  type SessionContext,
  type SessionHubDeps,
  SessionHubError,
  sessionKey
} from "./sessionHubTypes.ts"

export const sessionEffectRuntime: ManagedRuntime.ManagedRuntime<never, never> =
  ManagedRuntime.make(Layer.empty)

export const publishSnapshotEffect = (
  session: ManagedSession,
  next: SessionSnapshot
): Effect.Effect<void> =>
  Effect.suspend(() => {
    session.lastActiveAt = Date.now()
    session.snapshot = next
    return PubSub.publish(session.pubsub, next).pipe(Effect.asVoid)
  })

export const publishSnapshot = (session: ManagedSession, next: SessionSnapshot): void => {
  sessionEffectRuntime.runSync(publishSnapshotEffect(session, next))
}

export const createSessionStateManager = (deps: SessionHubDeps) => {
  const { store, backend, teamProjectStore, uploadStoreOpt, sessions, callbacks } = deps

  const publish = publishSnapshot
  const publishEffect = publishSnapshotEffect

  /**
   * Enforces write authorization before any mutating session action (`startTurn`,
   * `approve`, `steer`, `stop`, queue edits, provider/runtime switches, or handoffs)
   * can run against a session owned by `managed.accountId`.
   *
   * Closes BOTH read-only `isShared: true` share links and team `viewer` roles so
   * dispatching to the sandbox bridge under the canonical conversation owner
   * (`managed.accountId`) can NEVER be abused by read-only viewers or outsiders.
   */
  const assertSessionWriteAccess = (
    callerAccountId: string,
    sessionId: string,
    managed: ManagedSession,
    convHint?: ConversationSummary | null
  ): Effect.Effect<void, SessionHubError> =>
    Effect.gen(function*() {
      const ownerAccountId = managed.accountId
      if (ownerAccountId.length === 0 || callerAccountId === ownerAccountId) {
        return
      }
      const conv =
        convHint !== undefined
          ? convHint
          : yield* store
              .getConversation(callerAccountId, sessionId)
              .pipe(Effect.orElseSucceed(() => null))
      if (conv === null) {
        return yield* Effect.fail(
          new SessionHubError("Conversation not found or access denied.", 403)
        )
      }
      let effectiveTeamId = (conv.teamId ?? managed.snapshot.teamId ?? "").trim()
      const projectId = (conv.projectId ?? managed.snapshot.projectId ?? "").trim()
      if (
        effectiveTeamId.length === 0 &&
        projectId.length > 0 &&
        teamProjectStore._tag === "Some"
      ) {
        const proj = yield* teamProjectStore.value
          .getProject(callerAccountId, projectId)
          .pipe(Effect.orElseSucceed(() => null))
        effectiveTeamId = (proj?.teamId ?? "").trim()
      }
      if (effectiveTeamId.length === 0) {
        return yield* Effect.fail(
          new SessionHubError(
            "Read-only access: only the conversation owner or team writers can modify this session.",
            403
          )
        )
      }
      if (teamProjectStore._tag === "Some") {
        const verifiedTeam = yield* teamProjectStore.value
          .getTeam(callerAccountId, effectiveTeamId)
          .pipe(Effect.orElseSucceed(() => null))
        if (verifiedTeam === null) {
          return yield* Effect.fail(
            new SessionHubError("You do not have access to this team conversation.", 403)
          )
        }
        const memberRole =
          verifiedTeam.currentUserRole ??
          verifiedTeam.members.find((m) => m.accountId === callerAccountId)?.role ??
          "viewer"
        if (!canWriteTeamRole(memberRole)) {
          return yield* Effect.fail(
            new SessionHubError(
              "Read-only access: team viewers cannot send messages or control this session.",
              403
            )
          )
        }
      }
    })

  const evictIdleRemoteSessions = (
    accountId: string,
    keepKey: string
  ): Effect.Effect<void> =>
    Effect.gen(function*() {
      if (backend.mode !== "remote_sandbox") return
      const attached = Array.from(sessions.entries()).filter(
        ([k, s]) => k !== keepKey && s.accountId === accountId && s.worker !== null
      )
      if (attached.length < SB_MAX_PER_ACCT) return
      const idleCandidates = attached
        .filter(
          ([, s]) =>
            s.subscribers === 0 &&
            s.snapshot.status !== "running" &&
            s.snapshot.status !== "waiting_approval"
        )
        .sort(([, a], [, b]) => a.lastActiveAt - b.lastActiveAt)
      const needToFree = attached.length - SB_MAX_PER_ACCT + 1
      for (const [oldKey, oldSession] of idleCandidates.slice(0, needToFree)) {
        const oldWorker = oldSession.worker
        oldSession.worker = null
        sessions.delete(oldKey)
        if (oldWorker?.detach) {
          yield* oldWorker.detach().pipe(Effect.ignore)
        }
        yield* Scope.close(oldSession.scope, Exit.void).pipe(Effect.ignore)
      }
    })

  const persistWorkerEventEffect = (
    session: ManagedSession,
    ev: WorkerEvent
  ): Effect.Effect<void> => {
    const cloudEv = workerEventToCloudEventInput(ev)
    if (!cloudEv) return Effect.void
    const compute =
      session.worker?.mode === "local_worker"
        ? "local"
        : session.activeRoute === "simple_chat" && session.worker === null
          ? "cloud"
          : "sandbox"
    const turnId = session.currentTurnId
    const model = session.snapshot.model
    const cwd = session.snapshot.cwd
    return store
      .appendEvent(session.accountId, {
        conversation: session.sessionId,
        turn: turnId,
        event: cloudEv,
        compute,
        model,
        costMsat: 0,
        sourceDevice: "web",
        workspace: cwd
      })
      .pipe(Effect.ignore)
  }

  const persistWorkerEvent = (session: ManagedSession, ev: WorkerEvent): void => {
    const persistEff = persistWorkerEventEffect(session, ev)
    if (persistEff === Effect.void) return
    session.persistChain = session.persistChain.then(() =>
      sessionEffectRuntime.runPromise(persistEff)
    )
  }

  const syncManagedFromStore = (
    managed: ManagedSession,
    viewerAccountId?: string | undefined
  ): Effect.Effect<boolean, SessionHubError> =>
    Effect.gen(function*() {
      const lookupAccount = viewerAccountId ?? managed.accountId
      const conv = yield* store
        .getConversation(lookupAccount, managed.sessionId)
        .pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))
      if (!conv) return false
      const hasNewEvents = conv.lastEventId > managed.lastDbEventId
      const hasNewTitle = conv.title.length > 0 && conv.title !== managed.snapshot.title
      const hasNewScope =
        (conv.teamId ?? undefined) !== (managed.snapshot.teamId ?? undefined) ||
        (conv.projectId ?? undefined) !== (managed.snapshot.projectId ?? undefined) ||
        (conv.executionTarget ?? undefined) !== (managed.snapshot.executionTarget ?? undefined) ||
        (conv.desktopHostId ?? undefined) !== (managed.snapshot.desktopHostId ?? undefined) ||
        (conv.branchName ?? undefined) !== (managed.snapshot.branchName ?? undefined)
      if (!hasNewEvents && !hasNewTitle && !hasNewScope) return false

      const persistedEvents = yield* loadAllConversationEvents(
        store,
        lookupAccount,
        managed.sessionId
      ).pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))

      const folded = foldCloudEventsToSnapshot(managed.sessionId, conv, persistedEvents, {
        defaultCwd: managed.snapshot.cwd || defaultCwd(),
        defaultModel: managed.snapshot.model,
        workerPid: managed.worker?.pid ?? null,
        nowMs: Date.now()
      })
      const maxEvId = Math.max(
        conv.lastEventId,
        persistedEvents.length > 0 ? persistedEvents[persistedEvents.length - 1]!.eventId : 0
      )
      const lastEvTs =
        persistedEvents.length > 0
          ? persistedEvents[persistedEvents.length - 1]!.createdAtMs
          : conv.updatedAtMs
      managed.lastDbEventId = Math.max(managed.lastDbEventId, maxEvId)
      if (lastEvTs > managed.lastEventAtMs) managed.lastEventAtMs = lastEvTs
      managed.nextMsgSeq = folded.messages.length
      managed.nextToolSeq = folded.messages.reduce((sum, m) => sum + m.tools.length, 0)
      managed.queuedTurns = [...(folded.queuedTurns ?? [])]
      if (persistedEvents.length > 0) {
        const lastTurn = persistedEvents[persistedEvents.length - 1]!.turn
        if (lastTurn.length > 0) managed.currentTurnId = lastTurn
      }
      yield* publishEffect(managed, {
        ...folded,
        seq: Math.max(managed.snapshot.seq + 1, folded.seq),
        todos: managed.snapshot.todos,
        queuedTurns: [...managed.queuedTurns]
      })
      return true
    })

  const ensureManaged = (
    accountId: string,
    sessionId: string,
    requestedCwd?: string,
    opts?: { readonly createIfMissing?: boolean | undefined }
  ): Effect.Effect<ManagedSession, SessionHubError> =>
    Effect.gen(function*() {
      const cwd = requestedCwd && requestedCwd.length > 0 ? requestedCwd : defaultCwd()
      const foundConv = yield* store
        .getConversation(accountId, sessionId)
        .pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))

      const ownerAccountId = foundConv?.account ?? accountId
      const key = sessionKey(ownerAccountId, sessionId)
      const existing = sessions.get(key)
      if (existing) {
        if (existing.worker === null) {
          yield* syncManagedFromStore(existing, accountId)
        }
        return existing
      }

      const conv =
        foundConv !== null
          ? foundConv
          : opts?.createIfMissing === true
            ? yield* store
                .ensureConversation(accountId, sessionId, { workspace: cwd, sourceDevice: "web" })
                .pipe(
                  Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status))
                )
            : null

      const persistedEvents =
        conv !== null
          ? yield* loadAllConversationEvents(store, accountId, sessionId).pipe(
              Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status))
            )
          : []

      const folded = foldCloudEventsToSnapshot(sessionId, conv, persistedEvents, {
        defaultCwd: cwd,
        workerPid: null,
        nowMs: Date.now()
      })
      if (
        conv !== null &&
        typeof conv.activeTurnId === "string" &&
        conv.activeTurnId.trim().length > 0 &&
        folded.status === "ready" &&
        isTurnActivityStale(
          persistedEvents.length > 0
            ? persistedEvents[persistedEvents.length - 1]!.createdAtMs
            : conv.updatedAtMs
        )
      ) {
        const staleTurnId = conv.activeTurnId.trim()
        const settleAtMs =
          persistedEvents.length > 0 && persistedEvents[persistedEvents.length - 1]!.createdAtMs > 0
            ? persistedEvents[persistedEvents.length - 1]!.createdAtMs
            : conv.updatedAtMs
        const alreadyHasTerminal = persistedEvents.some(
          (ev) =>
            ev.turn === staleTurnId &&
            (ev.kind === "completed" || ev.kind === "failed" || ev.kind === "cancelled")
        )
        if (!alreadyHasTerminal) {
          yield* store
            .appendEvent(ownerAccountId, {
              conversation: sessionId,
              turn: staleTurnId,
              event: {
                kind: "cancelled",
                text: "",
                stopReason: "interrupted",
                createdAtMs: settleAtMs
              },
              compute: "sandbox",
              model: folded.model,
              sourceDevice: "control_plane",
              workspace: conv.workspace
            })
            .pipe(Effect.ignore)
        }
        yield* store
          .updateTurnState(ownerAccountId, staleTurnId, {
            state: TURN_STATE_CANCELLED,
            stopReason: "interrupted",
            updatedAtMs: settleAtMs
          })
          .pipe(Effect.ignore)
      }
      const maxEvId = Math.max(
        conv?.lastEventId ?? 0,
        persistedEvents.length > 0 ? persistedEvents[persistedEvents.length - 1]!.eventId : 0
      )
      const lastTurn =
        persistedEvents.length > 0 && persistedEvents[persistedEvents.length - 1]!.turn.length > 0
          ? persistedEvents[persistedEvents.length - 1]!.turn
          : makeTurnId()

      const lastEvTs =
        persistedEvents.length > 0
          ? persistedEvents[persistedEvents.length - 1]!.createdAtMs
          : (conv?.updatedAtMs ?? 0)
      const sessionScope = yield* Scope.make()
      const pubsub = yield* PubSub.sliding<SessionSnapshot>(256)
      const hadCloudClonePhase = persistedEvents.some(
        (ev) =>
          ev.kind === "started" &&
          (ev.stopReason === "phase:cloning_repos" || ev.stopReason === "phase:hydrating_repos")
      )
      const hadConnectedDeviceRoute = persistedEvents.some(
        (ev) =>
          ev.kind === "user_message" &&
          ev.stopReason.startsWith("route:connected_device:")
      )
      const hadWorkspaceTools =
        hadCloudClonePhase ||
        (!hadConnectedDeviceRoute &&
          folded.messages.some(
            (m) =>
              m.role === "assistant" &&
              (m.tools.length > 0 ||
                (m.activity?.some((a) => a.kind === "command" || a.kind === "view") ?? false))
          ))
      const canonicalAccountId = conv?.account ?? accountId
      const canonicalKey = sessionKey(canonicalAccountId, sessionId)
      const managed: ManagedSession = {
        accountId: canonicalAccountId,
        sessionId,
        pubsub,
        scope: sessionScope,
        snapshot: folded,
        worker: null,
        currentTurnId: lastTurn,
        lastDbEventId: maxEvId,
        lastEventAtMs: lastEvTs,
        nextMsgSeq: folded.messages.length,
        nextToolSeq: folded.messages.reduce((sum, m) => sum + m.tools.length, 0),
        subscribers: 0,
        lastActiveAt: Date.now(),
        accountKind: "dev",
        sandboxBooted: hadWorkspaceTools,
        activeRoute: null,
        activeTargetHostId: null,
        activeTargetHostLabel: null,
        activeTurnStartedAtMs: 0,
        reconnectTimer: null,
        persistChain: Promise.resolve(),
        goalState: null,
        goalAuditChain: Promise.resolve(),
        activeProviderAccountId: folded.providerAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID,
        activeProviderLabel: folded.providerLabel ?? "OpenAgents Managed",
        activeRuntimeId: folded.runtimeId ?? null,
        activeRuntimeKind: folded.runtimeKind ?? null,
        activeRuntimeLabel: folded.runtimeLabel ?? null,
        activeRuntimeCapabilities: folded.runtimeCapabilities ?? null,
        activeHarness: isProviderHarness(folded.harness) ? folded.harness : "oa-worker",
        activeProviderRateLimited: false,
        activeExecutionTarget:
          conv?.executionTarget === "cloud" || conv?.executionTarget === "desktop"
            ? conv.executionTarget
            : (folded.executionTarget ?? null),
        activeDesktopHostId: conv?.desktopHostId ?? folded.desktopHostId ?? null,
        activeBranchName: conv?.branchName ?? folded.branchName ?? null,
        pendingHandoffRecall: null,
        pendingHandoffGitContext: null,
        pendingHandoffModelContextWindow: null,
        pendingHandoffTokenBudget: null,
        pendingHandoffCheckpoint: null,
        pendingHandoffCheckpointStorageId: null,
        forceNextRecall: false,
        queuedTurns: [...(folded.queuedTurns ?? [])],
        drainingQueue: false
      }
      sessions.set(canonicalKey, managed)
      return managed
    })

  const persistQueuedTurns = (
    managed: ManagedSession
  ): Effect.Effect<SessionSnapshot> =>
    Effect.gen(function*() {
      const snapshotQueue = [...managed.queuedTurns]
      const nextSnap: SessionSnapshot = {
        ...managed.snapshot,
        seq: managed.snapshot.seq + 1,
        queuedTurns: snapshotQueue
      }
      yield* publishEffect(managed, nextSnap)
      const appended = yield* store
        .appendEvent(managed.accountId, {
          conversation: managed.sessionId,
          turn: managed.currentTurnId || makeTurnId(),
          event: {
            kind: "unknown",
            stopReason: QUEUED_TURNS_TOOL_NAME,
            toolName: QUEUED_TURNS_TOOL_NAME,
            toolArgs: encodeQueuedTurnsToolArgs(snapshotQueue),
            createdAtMs: Date.now()
          },
          compute: managed.worker?.mode === "local_worker" ? "local" : "sandbox",
          model: managed.snapshot.model,
          costMsat: 0,
          sourceDevice: "web",
          workspace: managed.snapshot.cwd
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (appended && appended.eventId > managed.lastDbEventId) {
        managed.lastDbEventId = appended.eventId
        managed.lastEventAtMs = appended.createdAtMs
      }
      return managed.snapshot
    })

  const drainNextQueuedTurn = (
    managed: ManagedSession
  ): Effect.Effect<void> =>
    Effect.gen(function*() {
      if (managed.drainingQueue || managed.queuedTurns.length === 0 || callbacks.startTurn === null) {
        return
      }
      managed.drainingQueue = true
      const nextItem = managed.queuedTurns.shift()
      if (!nextItem) {
        managed.drainingQueue = false
        return
      }
      yield* persistQueuedTurns(managed)
      const startReq: StartTurnRequest = {
        task: nextItem.text,
        ...(nextItem.attachments && nextItem.attachments.length > 0
          ? { attachments: [...nextItem.attachments] }
          : {}),
        ...(nextItem.fileAttachments && nextItem.fileAttachments.length > 0
          ? { fileAttachments: [...nextItem.fileAttachments] }
          : {}),
        ...(nextItem.contextChips && nextItem.contextChips.length > 0
          ? { contextChips: [...nextItem.contextChips] }
          : {}),
        ...(nextItem.model !== undefined ? { model: nextItem.model } : {}),
        ...(nextItem.effort !== undefined ? { effort: nextItem.effort } : {}),
        ...(nextItem.mode !== undefined ? { mode: nextItem.mode } : {}),
        ...(nextItem.gated !== undefined ? { gated: nextItem.gated } : {}),
        ...(nextItem.environmentId !== undefined
          ? { environmentId: nextItem.environmentId }
          : {}),
        ...(nextItem.teamId !== undefined ? { teamId: nextItem.teamId } : {}),
        ...(nextItem.projectId !== undefined ? { projectId: nextItem.projectId } : {})
      }
      yield* callbacks
        .startTurn(managed.sessionId, startReq, {
          accountId: managed.accountId,
          accountKind: managed.accountKind,
          callbackUrl: managed.lastCallbackUrl
        })
        .pipe(Effect.ignore)
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          managed.drainingQueue = false
        })
      )
    )

  const listQueue = (sessionId: string, ctx?: SessionContext | undefined) =>
    Effect.gen(function*() {
      const accountId = resolveAccount(ctx)
      const managed = yield* ensureManaged(accountId, sessionId)
      return [...managed.queuedTurns]
    })

  const enqueueTurn = (
    sessionId: string,
    req: EnqueueTurnRequest,
    ctx?: SessionContext | undefined
  ) =>
    Effect.gen(function*() {
      const text = req.task.trim()
      const attachments = sanitizeImageAttachments(req.attachments)
      const fileAttachments = req.fileAttachments ?? []
      const contextChips = req.contextChips ?? []
      if (
        text.length === 0 &&
        attachments.length === 0 &&
        fileAttachments.length === 0 &&
        contextChips.length === 0
      ) {
        return yield* Effect.fail(
          new SessionHubError(
            "Queued follow-up must have text, attachments, or context chips",
            400
          )
        )
      }
      const accountId = resolveAccount(ctx)
      const managed = yield* ensureManaged(accountId, sessionId, undefined, {
        createIfMissing: true
      })
      yield* assertSessionWriteAccess(accountId, sessionId, managed)
      if (ctx?.accountKind !== undefined) {
        managed.accountKind = ctx.accountKind
      }
      if (ctx?.callbackUrl) {
        managed.lastCallbackUrl = ctx.callbackUrl
      }
      const keepQueueFileAttachments = (
        files: ReadonlyArray<FileAttachmentRef>
      ): ReadonlyArray<FileAttachmentRef> =>
        files.map((f) =>
          f.uploadId !== undefined ? stripFileAttachmentExtractedTextForEvent([f])[0]! : f
        )
      const nowMs = Date.now()
      const item: QueuedTurnItem = {
        id: `q_${makeTurnId().slice(4, 20)}`,
        text,
        ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
        ...(fileAttachments.length > 0
          ? { fileAttachments: [...keepQueueFileAttachments(fileAttachments)] }
          : {}),
        ...(contextChips.length > 0 ? { contextChips: [...contextChips] } : {}),
        ...(req.model !== undefined ? { model: req.model } : {}),
        ...(req.effort !== undefined ? { effort: req.effort } : {}),
        ...(req.mode !== undefined ? { mode: req.mode } : {}),
        ...(req.gated !== undefined ? { gated: req.gated } : {}),
        ...(req.environmentId !== undefined ? { environmentId: req.environmentId } : {}),
        ...(req.teamId !== undefined ? { teamId: req.teamId } : {}),
        ...(req.projectId !== undefined ? { projectId: req.projectId } : {}),
        createdAtMs: nowMs,
        updatedAtMs: nowMs
      }
      managed.queuedTurns.push(item)
      const snapshot = yield* persistQueuedTurns(managed)
      return { item, queue: [...managed.queuedTurns], snapshot }
    })

  const editQueuedTurn = (
    sessionId: string,
    queuedId: string,
    req: EditQueuedTurnRequest,
    ctx?: SessionContext | undefined
  ) =>
    Effect.gen(function*() {
      const accountId = resolveAccount(ctx)
      const managed = yield* ensureManaged(accountId, sessionId)
      yield* assertSessionWriteAccess(accountId, sessionId, managed)
      const idx = managed.queuedTurns.findIndex((item) => item.id === queuedId)
      if (idx < 0) {
        return yield* Effect.fail(new SessionHubError("Queued turn not found", 404))
      }
      const existing = managed.queuedTurns[idx]!
      const nextText = req.task !== undefined ? req.task.trim() : existing.text
      const nextAttachments =
        req.attachments !== undefined
          ? sanitizeImageAttachments(req.attachments)
          : (existing.attachments ?? [])
      const nextFileAttachments =
        req.fileAttachments !== undefined
          ? req.fileAttachments.map((f) =>
              f.uploadId !== undefined ? stripFileAttachmentExtractedTextForEvent([f])[0]! : f
            )
          : (existing.fileAttachments ?? [])
      const nextContextChips =
        req.contextChips !== undefined ? req.contextChips : (existing.contextChips ?? [])
      if (
        nextText.length === 0 &&
        nextAttachments.length === 0 &&
        nextFileAttachments.length === 0 &&
        nextContextChips.length === 0
      ) {
        return yield* Effect.fail(new SessionHubError("Queued turn cannot be empty", 400))
      }
      const updated: QueuedTurnItem = {
        id: existing.id,
        text: nextText,
        ...(nextAttachments.length > 0 ? { attachments: [...nextAttachments] } : {}),
        ...(nextFileAttachments.length > 0
          ? { fileAttachments: [...nextFileAttachments] }
          : {}),
        ...(nextContextChips.length > 0 ? { contextChips: [...nextContextChips] } : {}),
        ...(req.model !== undefined
          ? { model: req.model }
          : existing.model !== undefined
            ? { model: existing.model }
            : {}),
        ...(req.effort !== undefined
          ? { effort: req.effort }
          : existing.effort !== undefined
            ? { effort: existing.effort }
            : {}),
        ...(req.mode !== undefined
          ? { mode: req.mode }
          : existing.mode !== undefined
            ? { mode: existing.mode }
            : {}),
        ...(req.gated !== undefined
          ? { gated: req.gated }
          : existing.gated !== undefined
            ? { gated: existing.gated }
            : {}),
        ...(existing.environmentId !== undefined
          ? { environmentId: existing.environmentId }
          : {}),
        ...(existing.teamId !== undefined ? { teamId: existing.teamId } : {}),
        ...(existing.projectId !== undefined ? { projectId: existing.projectId } : {}),
        createdAtMs: existing.createdAtMs,
        updatedAtMs: Date.now()
      }
      managed.queuedTurns[idx] = updated
      const snapshot = yield* persistQueuedTurns(managed)
      return { item: updated, queue: [...managed.queuedTurns], snapshot }
    })

  const removeQueuedTurn = (
    sessionId: string,
    queuedId: string,
    ctx?: SessionContext | undefined
  ) =>
    Effect.gen(function*() {
      const accountId = resolveAccount(ctx)
      const managed = yield* ensureManaged(accountId, sessionId)
      yield* assertSessionWriteAccess(accountId, sessionId, managed)
      const idx = managed.queuedTurns.findIndex((item) => item.id === queuedId)
      if (idx < 0) {
        return { removed: false, queue: [...managed.queuedTurns], snapshot: managed.snapshot }
      }
      managed.queuedTurns.splice(idx, 1)
      const snapshot = yield* persistQueuedTurns(managed)
      return { removed: true, queue: [...managed.queuedTurns], snapshot }
    })

  const promoteQueuedTurn = (
    sessionId: string,
    queuedId: string,
    ctx?: SessionContext | undefined
  ) =>
    Effect.gen(function*() {
      const accountId = resolveAccount(ctx)
      const managed = yield* ensureManaged(accountId, sessionId)
      yield* assertSessionWriteAccess(accountId, sessionId, managed)
      const idx = managed.queuedTurns.findIndex((item) => item.id === queuedId)
      if (idx < 0) {
        return yield* Effect.fail(new SessionHubError("Queued turn not found", 404))
      }
      const [item] = managed.queuedTurns.splice(idx, 1)
      yield* persistQueuedTurns(managed)
      const isRunning =
        managed.snapshot.status === "running" ||
        managed.snapshot.status === "waiting_approval"

      if (isRunning) {
        const resolvedFiles: ReadonlyArray<FileAttachmentRef> =
          item!.fileAttachments && item!.fileAttachments.length > 0 && uploadStoreOpt._tag === "Some"
            ? yield* uploadStoreOpt.value.resolveAttachmentsForTurn(
                accountId,
                sessionId,
                item!.fileAttachments
              )
            : (item!.fileAttachments ?? [])
        const steerText = buildTaskWithComposerContext({
          prompt: item!.text,
          contextChips: item!.contextChips,
          fileAttachments: resolvedFiles
        })
        const snap = yield* callbacks.steer!(
          sessionId,
          {
            steer: steerText.length > 0 ? steerText : "Continue with attached context.",
            turn: managed.snapshot.activeTurn
          },
          ctx
        )
        return { mode: "steered" as const, queue: [...managed.queuedTurns], snapshot: snap }
      }

      const snap = yield* callbacks.startTurn!(
        sessionId,
        {
          task: item!.text,
          ...(item!.attachments && item!.attachments.length > 0
            ? { attachments: [...item!.attachments] }
            : {}),
          ...(item!.fileAttachments && item!.fileAttachments.length > 0
            ? { fileAttachments: [...item!.fileAttachments] }
            : {}),
          ...(item!.contextChips && item!.contextChips.length > 0
            ? { contextChips: [...item!.contextChips] }
            : {}),
          ...(item!.model !== undefined ? { model: item!.model } : {}),
          ...(item!.effort !== undefined ? { effort: item!.effort } : {}),
          ...(item!.mode !== undefined ? { mode: item!.mode } : {}),
          ...(item!.gated !== undefined ? { gated: item!.gated } : {}),
          ...(item!.environmentId !== undefined
            ? { environmentId: item!.environmentId }
            : {}),
          ...(item!.teamId !== undefined ? { teamId: item!.teamId } : {}),
          ...(item!.projectId !== undefined ? { projectId: item!.projectId } : {})
        },
        ctx
      )
      return { mode: "started" as const, queue: [...managed.queuedTurns], snapshot: snap }
    })

  return {
    publish,
    publishEffect,
    assertSessionWriteAccess,
    evictIdleRemoteSessions,
    persistWorkerEvent,
    persistWorkerEventEffect,
    syncManagedFromStore,
    ensureManaged,
    persistQueuedTurns,
    drainNextQueuedTurn,
    listQueue,
    enqueueTurn,
    editQueuedTurn,
    removeQueuedTurn,
    promoteQueuedTurn
  }
}

export type SessionStateManager = ReturnType<typeof createSessionStateManager>
