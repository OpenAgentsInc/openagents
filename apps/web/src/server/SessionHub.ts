import { Context, type Deferred, Duration, Effect, Exit, Layer, Schedule, Scope, Stream } from "effect"
import type {
  ApproveRequest,
  EditQueuedTurnRequest,
  EnqueueTurnRequest,
  HandoffTargetRequest,
  SteerRequest,
  StopRequest,
  SwitchProviderRequest,
  SwitchRuntimeRequest
} from "@openagentsinc/shared/api.ts"
import { settleMessageActivity } from "@openagentsinc/shared/activity-fold.ts"
import type {
  GoalLifecycleState,
  GoalSpecInput,
  GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
import type { TurnExecutionRoute } from "@openagentsinc/shared/sandbox-boot-decision.ts"
import {
  isTurnActivityStale,
  TURN_STATE_CANCELLED,
  TURN_STATE_RUNNING,
  type SideEffectTarget
} from "@openagentsinc/shared/turn-recovery.ts"
import type {
  QueuedTurnItem,
  SessionSnapshot
} from "@openagentsinc/shared/wire.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { ScopedConnectorService } from "./connectors/ScopedConnectorService.ts"
import { AgentRuntimeStore } from "./AgentRuntimeStore.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import { DesktopHostHub } from "./DesktopHostHub.ts"
import { EnvironmentStore } from "./EnvironmentStore.ts"
import { GitHubConnectionStore } from "./GitHubConnectionStore.ts"
import { GitHubPrService } from "./GitHubPrService.ts"
import { GoalVerifier } from "./GoalVerifier.ts"
import { MemoryLedgerStore } from "./MemoryLedgerStore.ts"
import { MobilePushService } from "./MobilePushService.ts"
import { ProjectWorkspaceStore } from "./ProjectWorkspaceStore.ts"
import { ProviderAccountService } from "./ProviderAccountService.ts"
import {
  type SandboxBridgeError,
  WorkerBackend
} from "./SandboxBridge.ts"
import {
  COMPOSER_CONTEXT_TOOL_NAME,
  encodeComposerContextToolArgs
} from "@openagentsinc/shared/composer.ts"
import {
  formatMultiplayerSpeakerTask,
  hasMultipleMessageAuthors
} from "@openagentsinc/shared/cloud-wire.ts"
import type { MessageAuthor } from "@openagentsinc/shared/wire.ts"
import { SessionEventStore } from "./SessionEventStore.ts"
import { SessionUploadStore } from "./SessionUploadStore.ts"
import {
  executeWithSideEffectOutbox,
  type SideEffectBlockedError,
  type SideEffectReceiptMetadata
} from "./SideEffectOutbox.ts"
import { appendSteerMessage } from "./session/sessionEventReducer.ts"
import {
  type ExtendedHealthResponse,
  type HandoffTargetResult,
  type ManagedSession,
  type RecoverTurnsSummary,
  type RemotePrCheckoutOutcome,
  type RemotePrCheckoutRunner,
  resolveAccount,
  resolveKind,
  type SessionContext,
  type SessionHubCallbacks,
  type SessionHubDeps,
  SessionHubError,
  sessionKey,
  type StartTurnInput,
  type SwitchProviderResult,
  type SwitchRuntimeResult
} from "./session/sessionHubTypes.ts"
import { createSessionProviderRuntimeSwitch } from "./session/sessionProviderRuntimeSwitch.ts"
import { createSessionRecoveryAndGoals } from "./session/sessionRecoveryAndGoals.ts"
import { createStartTurnHandler } from "./session/sessionStartTurn.ts"
import { createSessionStateManager } from "./session/sessionStateManager.ts"
import { createSessionTargetHandoff } from "./session/sessionTargetHandoff.ts"
import { createSessionTurnContextHelpers } from "./session/sessionTurnContext.ts"
import { createSessionWorkerSupervisor } from "./session/sessionWorkerSupervisor.ts"
import { TeamProjectStore } from "./TeamProjectStore.ts"
import { WorkOSService } from "./WorkOSContract.ts"
import { WorkspaceService } from "./WorkspaceService.ts"

export {
  SessionHubError,
  type ExtendedHealthResponse,
  type HandoffTargetResult,
  type RecoverTurnsSummary,
  type RemotePrCheckoutOutcome,
  type RemotePrCheckoutRunner,
  type SessionContext,
  type StartTurnInput,
  type SwitchProviderResult,
  type SwitchRuntimeResult
}

export class SessionHub extends Context.Service<
  SessionHub,
  {
    readonly health: () => Effect.Effect<ExtendedHealthResponse>
    readonly getSnapshot: (
      sessionId: string,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<SessionSnapshot, SessionHubError>
    readonly subscribe: (
      sessionId: string,
      ctx?: (SessionContext & { readonly afterSeq?: number | undefined }) | undefined
    ) => Effect.Effect<Stream.Stream<SessionSnapshot>, SessionHubError>
    readonly startTurn: (
      sessionId: string,
      req: StartTurnInput,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<SessionSnapshot, SessionHubError>
    readonly approve: (
      sessionId: string,
      req: ApproveRequest,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<SessionSnapshot, SessionHubError>
    readonly steer: (
      sessionId: string,
      req: SteerRequest,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<SessionSnapshot, SessionHubError>
    readonly stop: (
      sessionId: string,
      req?: StopRequest | undefined,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<SessionSnapshot, SessionHubError>
    readonly listQueue: (
      sessionId: string,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<ReadonlyArray<QueuedTurnItem>, SessionHubError>
    readonly enqueueTurn: (
      sessionId: string,
      req: EnqueueTurnRequest,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<
      {
        readonly item: QueuedTurnItem
        readonly queue: ReadonlyArray<QueuedTurnItem>
        readonly snapshot: SessionSnapshot
      },
      SessionHubError
    >
    readonly editQueuedTurn: (
      sessionId: string,
      queuedId: string,
      req: EditQueuedTurnRequest,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<
      {
        readonly item: QueuedTurnItem
        readonly queue: ReadonlyArray<QueuedTurnItem>
        readonly snapshot: SessionSnapshot
      },
      SessionHubError
    >
    readonly removeQueuedTurn: (
      sessionId: string,
      queuedId: string,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<
      {
        readonly removed: boolean
        readonly queue: ReadonlyArray<QueuedTurnItem>
        readonly snapshot: SessionSnapshot
      },
      SessionHubError
    >
    readonly promoteQueuedTurn: (
      sessionId: string,
      queuedId: string,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<
      {
        readonly mode: "steered" | "started"
        readonly queue: ReadonlyArray<QueuedTurnItem>
        readonly snapshot: SessionSnapshot
      },
      SessionHubError
    >
    readonly recoverActiveTurns: (opts?: {
      readonly reason?: string | undefined
      readonly callbackUrl?: string | undefined
      readonly nowMs?: number | undefined
    }) => Effect.Effect<RecoverTurnsSummary, SessionHubError>
    readonly executeTurnSideEffect: <A, E>(opts: {
      readonly accountId: string
      readonly sessionId: string
      readonly turnId?: string | undefined
      readonly toolCallId?: string | undefined
      readonly idempotencyKey?: string | undefined
      readonly target: SideEffectTarget
      readonly toolName: string
      readonly args: unknown
      readonly summary?: string | undefined
      readonly verifiedRetry?: boolean | undefined
      readonly confirmationToken?: string | undefined
      readonly execute: (idempotencyKey: string) => Effect.Effect<A, E>
      readonly extractReceipt?: ((value: A) => SideEffectReceiptMetadata) | undefined
      readonly extractError?:
        | ((error: E) => { readonly httpStatus?: number | undefined; readonly error: string })
        | undefined
    }) => Effect.Effect<A, E | SideEffectBlockedError | SessionHubError>
    readonly getGoalState: (
      sessionId: string,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<GoalLifecycleState | null, SessionHubError>
    readonly getSessionRoutingHint?: (
      accountId: string,
      sessionId: string
    ) => Effect.Effect<{
      readonly route: TurnExecutionRoute | null
      readonly targetHostId: string | null
    } | null>
    readonly invalidateSessionCache?: (
      accountId: string,
      sessionId: string
    ) => Effect.Effect<void>
    readonly verifyGoalTurn: (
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
    ) => Effect.Effect<
      { readonly state: GoalLifecycleState; readonly report: GoalVerificationReport },
      SessionHubError
    >
    readonly switchProvider: (
      sessionId: string,
      req: SwitchProviderRequest,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<SwitchProviderResult, SessionHubError>
    readonly switchRuntime: (
      sessionId: string,
      req: SwitchRuntimeRequest,
      ctx?: SessionContext | undefined,
      opts?: {
        readonly checkoutRemotePrBranch?: RemotePrCheckoutRunner | undefined
      } | undefined
    ) => Effect.Effect<SwitchRuntimeResult, SessionHubError>
    readonly handoffTarget: (
      sessionId: string,
      req: HandoffTargetRequest,
      ctx?: SessionContext | undefined
    ) => Effect.Effect<HandoffTargetResult, SessionHubError>
  }
>()("oa-spike/SessionHub") {
  static readonly layer = Layer.effect(
    SessionHub,
    Effect.gen(function*() {
      const store = yield* SessionEventStore
      const backend = yield* WorkerBackend
      const envStore = yield* Effect.serviceOption(EnvironmentStore)
      const desktopHostHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const teamProjectStore = yield* Effect.serviceOption(TeamProjectStore)
      const projectWorkspaceStore = yield* Effect.serviceOption(ProjectWorkspaceStore)
      const ghStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
      const workosOpt = yield* Effect.serviceOption(WorkOSService)
      const ghPrServiceOpt = yield* Effect.serviceOption(GitHubPrService)
      const mcpVaultOpt = yield* Effect.serviceOption(McpCredentialVault)
      const mcpGatewayOpt = yield* Effect.serviceOption(McpGateway)
      const scopedConnectorsOpt = yield* Effect.serviceOption(ScopedConnectorService)
      const memoryLedgerStoreOpt = yield* Effect.serviceOption(MemoryLedgerStore)
      const providerAccountServiceOpt = yield* Effect.serviceOption(ProviderAccountService)
      const agentRuntimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const workspaceServiceOpt = yield* Effect.serviceOption(WorkspaceService)
      const mobilePushOpt = yield* Effect.serviceOption(MobilePushService)
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      const uploadStoreOpt = yield* Effect.serviceOption(SessionUploadStore)
      const goalVerifierOpt = yield* Effect.serviceOption(GoalVerifier)
      const goalVerifier =
        goalVerifierOpt._tag === "Some" ? goalVerifierOpt.value : GoalVerifier.makeFromEnv()

      const sessions = new Map<string, ManagedSession>()
      const pendingAttach = new Map<string, Deferred.Deferred<ManagedSession, SessionHubError>>()
      const callbacks: SessionHubCallbacks = {
        startTurn: null,
        steer: null,
        stop: null,
        approve: null
      }

      const deps: SessionHubDeps = {
        store,
        backend,
        envStore,
        desktopHostHubOpt,
        teamProjectStore,
        projectWorkspaceStore,
        ghStoreOpt,
        workosOpt,
        ghPrServiceOpt,
        mcpVaultOpt,
        mcpGatewayOpt,
        scopedConnectorsOpt,
        memoryLedgerStoreOpt,
        providerAccountServiceOpt,
        agentRuntimeStoreOpt,
        workspaceServiceOpt,
        mobilePushOpt,
        creditLedgerOpt,
        uploadStoreOpt,
        goalVerifier,
        sessions,
        pendingAttach,
        callbacks
      }

      const turnCtx = createSessionTurnContextHelpers(deps)
      const stateMgr = createSessionStateManager(deps)
      const recoveryAndGoals = createSessionRecoveryAndGoals(deps, turnCtx, stateMgr)
      const workerSup = createSessionWorkerSupervisor(deps, turnCtx, stateMgr, recoveryAndGoals)
      const startTurn = createStartTurnHandler(deps, turnCtx, stateMgr, workerSup)
      const { switchProvider, switchRuntime } = createSessionProviderRuntimeSwitch(
        deps,
        turnCtx,
        stateMgr
      )
      const handoffTarget = createSessionTargetHandoff(deps, turnCtx, stateMgr)

      yield* Effect.addFinalizer(() =>
        Effect.forEach(
          Array.from(sessions.values()),
          (s) =>
            Effect.sync(() => {
              if (s.reconnectTimer !== null) {
                clearTimeout(s.reconnectTimer)
                s.reconnectTimer = null
              }
            }).pipe(Effect.andThen(Scope.close(s.scope, Exit.void).pipe(Effect.ignore))),
          { discard: true }
        )
      )

      const hubApi = SessionHub.of({
        health: Effect.fn("SessionHub.health")(function*(): Effect.fn.Return<ExtendedHealthResponse> {
          const backendHealth = yield* backend.health()
          return {
            ok: backendHealth.worker.ready,
            controlPlaneOk: backendHealth.controlPlaneOk,
            storageMode: store.mode,
            backendMode: backendHealth.mode,
            worker: backendHealth.worker,
            activeSessions: sessions.size,
            cachedRepos: backendHealth.cachedRepos ?? []
          }
        }),

        getSnapshot: Effect.fn("SessionHub.getSnapshot")(function*(
          sessionId: string,
          ctx?: SessionContext | undefined
        ): Effect.fn.Return<SessionSnapshot, SessionHubError> {
          const accountId = resolveAccount(ctx)
          const kind = resolveKind(ctx)
          const session =
            backend.mode === "local_worker"
              ? yield* workerSup.attachWorker(accountId, kind, sessionId)
              : yield* stateMgr.ensureManaged(accountId, sessionId)
          return session.snapshot
        }),

        subscribe: Effect.fn("SessionHub.subscribe")(function*(
          sessionId: string,
          ctx?: (SessionContext & { readonly afterSeq?: number | undefined }) | undefined
        ): Effect.fn.Return<Stream.Stream<SessionSnapshot>, SessionHubError> {
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            const callbackUrl = ctx?.callbackUrl
            let session = yield* stateMgr.ensureManaged(accountId, sessionId)
            const isInMemoryDirectCloudTurn =
              session.activeRoute === "simple_chat" && session.worker === null
            let shouldAttachRemote =
              backend.mode === "remote_sandbox" &&
              !isInMemoryDirectCloudTurn &&
              (session.snapshot.status === "running" ||
                session.snapshot.status === "waiting_approval")
            if (shouldAttachRemote) {
              const latestTurn = yield* store
                .getLatestTurn(session.accountId, sessionId)
                .pipe(Effect.orElseSucceed(() => null))
              if (
                latestTurn !== null &&
                latestTurn.compute === "cloud" &&
                latestTurn.state === TURN_STATE_RUNNING &&
                !latestTurn.stopRequested &&
                !isTurnActivityStale(latestTurn.updatedAtMs, { maxIdleMs: 90_000 })
              ) {
                shouldAttachRemote = false
              }
            }
            if (backend.mode === "local_worker" || shouldAttachRemote) {
              session = yield* workerSup
                .attachWorker(accountId, kind, sessionId, undefined, callbackUrl, {
                  readOnlyAttach: backend.mode === "remote_sandbox"
                })
                .pipe(Effect.catch(() => Effect.succeed(session)))
            }
            const afterSeq = ctx?.afterSeq ?? -1
            session.subscribers += 1
            session.lastActiveAt = Date.now()
            const live = Stream.fromPubSub(session.pubsub)
            const key = sessionKey(session.accountId, sessionId)
            let lastIdleDbSyncMs = 0
            const liveWithDbFallback =
              backend.mode === "remote_sandbox"
                ? Stream.merge(
                    live,
                    Stream.fromSchedule(Schedule.spaced(Duration.millis(180))).pipe(
                      Stream.mapEffect(() => {
                        if (
                          session.worker !== null ||
                          session.subscribers === 0 ||
                          sessions.get(key) !== session
                        ) {
                          return Effect.void
                        }
                        const isActiveTurn =
                          session.snapshot.status === "running" ||
                          session.snapshot.status === "waiting_approval"
                        const nowMs = Date.now()
                        if (!isActiveTurn && nowMs - lastIdleDbSyncMs < 2_000) {
                          return Effect.void
                        }
                        lastIdleDbSyncMs = nowMs
                        return stateMgr
                          .syncManagedFromStore(session, accountId)
                          .pipe(Effect.ignore)
                      }),
                      Stream.filter((_): _ is never => false)
                    )
                  )
                : live
            const combined =
              afterSeq < 0 || session.snapshot.seq > afterSeq
                ? Stream.concat(Stream.succeed(session.snapshot), liveWithDbFallback)
                : liveWithDbFallback
            return combined.pipe(
              Stream.ensuring(
                Effect.gen(function*() {
                  session.subscribers = Math.max(0, session.subscribers - 1)
                  session.lastActiveAt = Date.now()
                  if (
                    backend.mode === "remote_sandbox" &&
                    session.subscribers === 0 &&
                    session.worker?.bridgePersists === true &&
                    session.worker.detach !== undefined
                  ) {
                    const detached = session.worker
                    session.worker = null
                    yield* detached.detach!().pipe(Effect.ignore)
                  }
                })
              )
            )
          }),

        startTurn,

        approve: Effect.fn("SessionHub.approve")(function*(
          sessionId: string,
          req: ApproveRequest,
          ctx?: SessionContext | undefined
        ): Effect.fn.Return<SessionSnapshot, SessionHubError> {
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            const { managed, worker: attachedWorker, useDirect } =
              yield* workerSup.ensureAttachedOrDirect(accountId, kind, sessionId, undefined, {
                preferDirectIfIdle: true
              })
            const cur = managed.snapshot
            const cleared =
              cur.pendingPermit !== null && cur.pendingPermit.ticket === req.ticket
                ? null
                : cur.pendingPermit
            stateMgr.publish(managed, {
              ...cur,
              seq: cur.seq + 1,
              status: cleared === null ? "running" : cur.status,
              pendingPermit: cleared
            })
            const appendedApproveEv = yield* store
              .appendEvent(accountId, {
                conversation: sessionId,
                turn: managed.currentTurnId,
                event: {
                  kind: "approval",
                  approvalStatus: req.answer ? "approved" : "denied",
                  ticket: req.ticket,
                  text: req.why ?? req.option ?? ""
                },
                compute: attachedWorker?.mode === "local_worker" ? "local" : "sandbox",
                model: cur.model,
                costMsat: 0
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (appendedApproveEv && appendedApproveEv.eventId > managed.lastDbEventId) {
              managed.lastDbEventId = appendedApproveEv.eventId
            }
            if (useDirect && backend.direct) {
              yield* backend.direct
                .sendAnswer(sessionId, req, managed.accountId)
                .pipe(
                  Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status))
                )
            } else if (attachedWorker) {
              yield* attachedWorker
                .sendAnswer(req)
                .pipe(
                  Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status))
                )
            }
            return managed.snapshot
          }),

        steer: Effect.fn("SessionHub.steer")(function*(
          sessionId: string,
          req: SteerRequest,
          ctx?: SessionContext | undefined
        ): Effect.fn.Return<SessionSnapshot, SessionHubError> {
            const steer = req.steer.trim()
            if (steer.length === 0) {
              return yield* Effect.fail(new SessionHubError("steer must be non-empty", 400))
            }
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            const { managed, worker: attachedWorker, useDirect } =
              yield* workerSup.ensureAttachedOrDirect(accountId, kind, sessionId, undefined, {
                preferDirectIfIdle: true
              })
            const id = req.id && req.id.length > 0 ? req.id : `steer-${Date.now()}`
            const cur = managed.snapshot
            const turnNum = req.turn ?? cur.activeTurn
            const steerSpeakerName =
              ctx?.label?.trim() ||
              (ctx?.email?.trim() ? ctx.email.trim().split("@")[0] ?? "" : "")
            const steerAuthor: MessageAuthor | undefined =
              steerSpeakerName.length > 0
                ? {
                    accountId,
                    name: steerSpeakerName,
                    ...(ctx?.email?.trim() ? { email: ctx.email.trim() } : {})
                  }
                : undefined
            const steerToolArgs =
              steerAuthor !== undefined
                ? encodeComposerContextToolArgs({ author: steerAuthor })
                : undefined
            const isMultiplayerSteer = Boolean(
              cur.teamId || cur.isShared || hasMultipleMessageAuthors(cur.messages, accountId)
            )
            const nextMessages = appendSteerMessage(managed, cur.messages, steer, turnNum).map(
              (m, idx, arr) =>
                idx === arr.length - 1 && m.role === "user" && steerAuthor !== undefined
                  ? { ...m, author: steerAuthor }
                  : m
            )
            stateMgr.publish(managed, {
              ...cur,
              seq: cur.seq + 1,
              status: "running",
              messages: nextMessages
            })
            const appendedSteerEv = yield* store
              .appendEvent(accountId, {
                conversation: sessionId,
                turn: managed.currentTurnId,
                event: {
                  kind: "approval",
                  approvalStatus: "steered",
                  text: steer,
                  ...(steerToolArgs !== undefined
                    ? { toolName: COMPOSER_CONTEXT_TOOL_NAME, toolArgs: steerToolArgs }
                    : {})
                },
                compute: attachedWorker?.mode === "local_worker" ? "local" : "sandbox",
                model: managed.snapshot.model,
                costMsat: 0
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (appendedSteerEv && appendedSteerEv.eventId > managed.lastDbEventId) {
              managed.lastDbEventId = appendedSteerEv.eventId
            }
            const steerPayload = {
              id,
              steer:
                isMultiplayerSteer && steerAuthor !== undefined
                  ? formatMultiplayerSpeakerTask(steer, steerAuthor)
                  : steer,
              turn: req.turn ?? managed.snapshot.activeTurn
            }
            if (useDirect && backend.direct) {
              yield* backend.direct
                .sendSteer(sessionId, steerPayload, managed.accountId)
                .pipe(
                  Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status))
                )
            } else if (attachedWorker) {
              yield* attachedWorker
                .sendSteer(steerPayload)
                .pipe(
                  Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status))
                )
            }
            return managed.snapshot
          }),

        stop: Effect.fn("SessionHub.stop")(function*(
          sessionId: string,
          req?: StopRequest | undefined,
          ctx?: SessionContext | undefined
        ): Effect.fn.Return<SessionSnapshot, SessionHubError> {
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            const { managed, worker: attachedWorker, useDirect } =
              yield* workerSup.ensureAttachedOrDirect(accountId, kind, sessionId, undefined, {
                preferDirectIfIdle: true
              })
            yield* store.markTurnStopRequested(managed.accountId, sessionId).pipe(Effect.ignore)
            if (managed.currentTurnId.length > 0) {
              yield* store
                .markTurnStopRequested(managed.accountId, sessionId, managed.currentTurnId)
                .pipe(Effect.ignore)
            }
            let stopDelivered = false
            if (useDirect && backend.direct) {
              const res = yield* backend.direct
                .sendStop(sessionId, req, managed.accountId)
                .pipe(Effect.result)
              if (res._tag === "Success") {
                stopDelivered = true
              } else if (
                managed.snapshot.status !== "running" &&
                managed.snapshot.status !== "waiting_approval"
              ) {
                return yield* Effect.fail(
                  new SessionHubError(res.failure.message, res.failure.status)
                )
              }
            } else if (attachedWorker) {
              const res = yield* attachedWorker.sendStop(req).pipe(Effect.result)
              if (res._tag === "Success") {
                stopDelivered = true
              } else if (
                managed.snapshot.status !== "running" &&
                managed.snapshot.status !== "waiting_approval"
              ) {
                return yield* Effect.fail(
                  new SessionHubError(res.failure.message, res.failure.status)
                )
              }
            }
            if (!stopDelivered) {
              const nowMs = Date.now()
              const settleTurnId = managed.currentTurnId
              if (settleTurnId.length > 0) {
                yield* store
                  .appendEvent(managed.accountId, {
                    conversation: sessionId,
                    turn: settleTurnId,
                    event: {
                      kind: "cancelled",
                      text: "",
                      stopReason: "stopped",
                      createdAtMs: nowMs
                    },
                    compute: "sandbox",
                    model: managed.snapshot.model,
                    sourceDevice: "control_plane",
                    workspace: managed.snapshot.cwd
                  })
                  .pipe(Effect.ignore)
                yield* store
                  .updateTurnState(managed.accountId, settleTurnId, {
                    state: TURN_STATE_CANCELLED,
                    stopReason: "stopped",
                    updatedAtMs: nowMs
                  })
                  .pipe(Effect.ignore)
              }
              const settledMessages = managed.snapshot.messages.map((m) =>
                m.streaming
                  ? settleMessageActivity(m, {
                      ending: "stopped",
                      nowMs,
                      markUnfinishedInterrupted: false
                    })
                  : m
              )
              stateMgr.publish(managed, {
                ...managed.snapshot,
                seq: managed.snapshot.seq + 1,
                status: "ready",
                messages: settledMessages,
                pendingPermit: null,
                phase: null,
                phaseDetail: null
              })
            }
            return managed.snapshot
          }),

        listQueue: stateMgr.listQueue,
        enqueueTurn: stateMgr.enqueueTurn,
        editQueuedTurn: stateMgr.editQueuedTurn,
        removeQueuedTurn: stateMgr.removeQueuedTurn,
        promoteQueuedTurn: stateMgr.promoteQueuedTurn,

        recoverActiveTurns: recoveryAndGoals.recoverActiveTurns,

        executeTurnSideEffect: (opts) =>
          Effect.gen(function*() {
            const explicitTurn = opts.turnId?.trim() || ""
            let turnId = explicitTurn
            if (turnId.length === 0) {
              const managed = sessions.get(sessionKey(opts.accountId, opts.sessionId))
              if (managed && managed.currentTurnId.length > 0) {
                turnId = managed.currentTurnId
              } else {
                const latest = yield* store
                  .getLatestTurn(opts.accountId, opts.sessionId)
                  .pipe(Effect.orElseSucceed(() => null))
                if (latest) {
                  turnId = latest.id
                }
              }
            }
            if (turnId.length === 0) {
              return yield* Effect.fail(
                new SessionHubError("No active turn found for side effect execution", 400)
              )
            }
            return yield* executeWithSideEffectOutbox(store, {
              ctx: {
                accountId: opts.accountId,
                conversationId: opts.sessionId,
                turnId,
                ...(opts.toolCallId !== undefined ? { toolCallId: opts.toolCallId } : {}),
                ...(opts.idempotencyKey !== undefined
                  ? { idempotencyKey: opts.idempotencyKey }
                  : {}),
                ...(opts.verifiedRetry !== undefined ? { verifiedRetry: opts.verifiedRetry } : {}),
                ...(opts.confirmationToken !== undefined
                  ? { confirmationToken: opts.confirmationToken }
                  : {}),
                sourceDevice: "control_plane"
              },
              target: opts.target,
              toolName: opts.toolName,
              args: opts.args,
              ...(opts.summary !== undefined ? { summary: opts.summary } : {}),
              execute: opts.execute,
              ...(opts.extractReceipt !== undefined ? { extractReceipt: opts.extractReceipt } : {}),
              ...(opts.extractError !== undefined ? { extractError: opts.extractError } : {})
            })
          }),

        getGoalState: recoveryAndGoals.getGoalState,

        getSessionRoutingHint: (accountId, sessionId) =>
          Effect.sync(() => {
            const managed = sessions.get(sessionKey(accountId, sessionId))
            if (!managed) return null
            return {
              route: managed.activeRoute,
              targetHostId: managed.activeTargetHostId
            }
          }),

        invalidateSessionCache: (accountId, sessionId) =>
          Effect.gen(function*() {
            const key = sessionKey(accountId, sessionId)
            const managed = sessions.get(key)
            if (!managed) return
            const detachedWorker = managed.worker
            managed.worker = null
            sessions.delete(key)
            if (detachedWorker?.detach) {
              yield* detachedWorker.detach().pipe(Effect.ignore)
            }
          }),

        verifyGoalTurn: recoveryAndGoals.verifyGoalTurn,
        switchProvider,
        switchRuntime,
        handoffTarget
      })

      callbacks.startTurn = hubApi.startTurn
      callbacks.steer = hubApi.steer
      callbacks.stop = hubApi.stop
      callbacks.approve = hubApi.approve
      return hubApi
    })
  )
}
