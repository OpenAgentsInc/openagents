/**
 * `SessionHost` Effect v4 service orchestrating `PsionicEngine` (`SessionRunner` +
 * `SessionEventBus` + `TaskRuntimeService`), sequenced Tier 2 session logs
 * (`after=<seq>&follow=true`), single-winner approval settlement (`409 ApprovalAlreadySettledError`),
 * `Ctrl+B` foreground promotion (`/background`), `/tasks`, and idle `<task-notification>` auto-wakeup.
 */
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { Teardown, withoutParentSpan } from "@openagentsinc/shared/effect"
import {
  compilePsionicEngineLayer,
  formatTaskNotificationsBlock,
  SessionEventBus,
  SessionRunner,
  TaskRuntimeService,
  type PsionicEngineServices,
  type SessionEventBusShape,
  type SessionRunnerShape,
  type TaskRuntime,
  type TaskState
} from "../psionic-engine/index.ts"
import {
  ApprovalAlreadySettledError,
  ApprovalNotFoundError,
  InvalidRequestError,
  ServerShuttingDownError,
  SessionBusyError,
  SessionNotFoundError
} from "../protocol/errors.ts"
import type {
  ApprovalRequestSnapshot,
  SessionLogEntry,
  SessionLogEventType
} from "../protocol/events.ts"
import type {
  AbortSessionRequest,
  ConfigureSessionRequest,
  CreateSessionRequest,
  ExecuteSessionCommandRequest,
  PromotedTaskSummary,
  PromptSessionRequest,
  RewindSessionRequest,
  SessionStatus,
  SessionSummaryInfo,
  SessionTaskOutputDeltaInfo,
  SessionTaskSummary,
  SettleApprovalRequest
} from "../protocol/session.ts"
import { makePsionicEngineSessionDriver } from "./defaultDriver.ts"
import { EventFeed } from "./eventFeed.ts"
import type {
  ApprovalPromptInput,
  ApprovalSettlementResult,
  PsionicSessionInstance,
  SessionHostOptions,
  SessionHostShape
} from "./sessionTypes.ts"

export const DEFAULT_SESSION_LOG_BUFFER_SIZE = 4_096
export const DEFAULT_SHUTDOWN_DEADLINE_MS = 10_000

interface PendingApprovalSlot {
  readonly snapshot: ApprovalRequestSnapshot
  readonly deferred: Deferred.Deferred<ApprovalSettlementResult>
  settled: boolean
}

interface ManagedEngineSession {
  readonly id: string
  readonly cwd: string
  readonly createdAt: string
  readonly createRequest: CreateSessionRequest
  readonly maxEventBufferSize: number
  readonly engineScope: Scope.Closeable
  readonly engineCtx: Context.Context<PsionicEngineServices>
  readonly runner: SessionRunnerShape
  readonly bus: SessionEventBusShape
  readonly taskRuntime: TaskRuntime
  readonly userStoppedTaskIds: Set<string>
  instance: PsionicSessionInstance
  status: SessionStatus
  updatedAt: string
  turns: number
  respawnCount: number
  totalInputTokens: number
  totalOutputTokens: number
  lastError?: string | undefined
  nextSeq: number
  readonly logBuffer: Array<SessionLogEntry>
  readonly logSubscribers: Set<Queue.Queue<SessionLogEntry, Cause.Done>>
  readonly pendingApprovals: Map<string, PendingApprovalSlot>
  readonly settledApprovals: Map<string, ApprovalSettlementResult>
  activeTurnDone?: Deferred.Deferred<void> | undefined
}

export class SessionHost extends Context.Service<SessionHost, SessionHostShape>()(
  "@openagentsinc/agent/server/SessionHost"
) {}

let idSeq = 0
const nextRandomId = (prefix: string, nowMs: number): string => {
  idSeq += 1
  const rand =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12)
      : `${nowMs.toString(36)}${idSeq.toString(36)}`
  return `${prefix}_${rand}`
}

function toSessionTaskSummary(task: TaskState): SessionTaskSummary {
  return {
    id: task.id,
    kind: task.kind,
    status: task.status,
    label: task.label,
    outputFile: task.outputFile,
    startedAt: task.startedAt,
    ...(task.finishedAt !== undefined ? { finishedAt: task.finishedAt } : {}),
    ...(task.exitCode !== undefined ? { exitCode: task.exitCode } : {}),
    ...(task.error !== undefined ? { error: task.error } : {}),
    ...(task.pid !== undefined ? { pid: task.pid } : {})
  }
}

export const makeSessionHost = Effect.fn("PsionicServer.SessionHost.make")(function* (
  options: SessionHostOptions = {}
) {
  const feed = yield* EventFeed
  const hostScope = yield* Scope.Scope
  const ambientCtx = yield* Effect.context<never>()
  const startedAtMs = yield* Clock.currentTimeMillis
  const startedAtIso = new Date(startedAtMs).toISOString()
  const serverId = options.serverId ?? nextRandomId("srv", startedAtMs)
  const version = options.version ?? "0.4.0-rc.3"
  const pid = options.pid ?? (typeof process === "object" ? process.pid : 0)
  const defaultDirectory =
    options.defaultDirectory ?? (typeof process === "object" ? process.cwd() : "/")
  const defaultBufferSize = Math.max(
    16,
    options.maxEventBufferSize ?? DEFAULT_SESSION_LOG_BUFFER_SIZE
  )
  const defaultDeadlineMs = Math.max(
    50,
    options.shutdownDeadlineMs ?? DEFAULT_SHUTDOWN_DEADLINE_MS
  )
  const driver = options.driver ?? makePsionicEngineSessionDriver()
  const sessions = new Map<string, ManagedEngineSession>()
  const creatingSessionIds = new Set<string>()
  let shuttingDown = false

  const toSummary = (entry: ManagedEngineSession): SessionSummaryInfo => {
    const reasoningEffort = entry.instance.getReasoningEffort?.()
    const contextWindowTokens = entry.instance.getContextWindowTokens?.()
    const availableModels = entry.instance.getAvailableModels?.()
    const hasForegroundTask =
      entry.instance.getHasForegroundTask?.() ?? entry.taskRuntime.hasForegroundTask()
    const runningBackgroundBashCount =
      entry.instance.getRunningBackgroundBashCount?.() ??
      entry.taskRuntime.getRunningBackgroundBashCount()
    const runningTaskCount =
      entry.instance.getRunningTaskCount?.() ?? entry.taskRuntime.getRunningTaskCount()
    return {
      id: entry.id,
      title: entry.instance.getTitle?.() ?? "Psionic Session",
      status: entry.status,
      cwd: entry.cwd,
      model: entry.instance.getModel(),
      provider: entry.instance.getProvider(),
      baseUrl: entry.instance.getBaseUrl(),
      permissionMode: entry.instance.getPermissionMode(),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      turns: entry.turns,
      respawnCount: entry.respawnCount,
      latestSeq: entry.nextSeq - 1,
      oldestBufferedSeq: entry.logBuffer[0]?.seq ?? 0,
      bufferedEventCount: entry.logBuffer.length,
      subscriberCount: entry.logSubscribers.size,
      totalInputTokens: entry.totalInputTokens,
      totalOutputTokens: entry.totalOutputTokens,
      ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
      ...(availableModels !== undefined ? { availableModels: [...availableModels] } : {}),
      pendingApprovals: [...entry.pendingApprovals.values()].map((p) => p.snapshot),
      hasForegroundTask,
      runningBackgroundBashCount,
      runningTaskCount,
      ...(entry.lastError !== undefined ? { lastError: entry.lastError } : {})
    }
  }

  const appendLog = (
    entry: ManagedEngineSession,
    type: SessionLogEventType,
    extra: Omit<SessionLogEntry, "seq" | "sessionID" | "timestamp" | "type"> = {},
    nowMs = Date.now()
  ): SessionLogEntry => {
    const seq = entry.nextSeq
    entry.nextSeq += 1
    const timestamp = new Date(nowMs).toISOString()
    entry.updatedAt = timestamp
    const logItem: SessionLogEntry = {
      seq,
      sessionID: entry.id,
      timestamp,
      type,
      ...extra
    }
    entry.logBuffer.push(logItem)
    if (entry.logBuffer.length > entry.maxEventBufferSize) {
      entry.logBuffer.splice(0, entry.logBuffer.length - entry.maxEventBufferSize)
    }
    for (const sub of [...entry.logSubscribers]) {
      if (!Queue.offerUnsafe(sub, logItem)) {
        entry.logSubscribers.delete(sub)
      }
    }
    feed.publishSync(
      {
        type: "session.log",
        directory: entry.cwd,
        sessionID: entry.id,
        data: logItem as unknown as Record<string, unknown>
      },
      nowMs
    )
    return logItem
  }

  const requireSession = (
    sessionID: string
  ): Effect.Effect<ManagedEngineSession, SessionNotFoundError> => {
    const found = sessions.get(sessionID)
    if (!found) {
      return Effect.fail(
        new SessionNotFoundError({
          sessionID,
          message: `Session '${sessionID}' not found`
        })
      )
    }
    return Effect.succeed(found)
  }

  const denyAllPendingApprovals = (entry: ManagedEngineSession, nowMs = Date.now()): void => {
    const settledAt = new Date(nowMs).toISOString()
    for (const [approvalID, slot] of entry.pendingApprovals.entries()) {
      entry.pendingApprovals.delete(approvalID)
      if (!slot.settled) {
        slot.settled = true
        const settlement: ApprovalSettlementResult = {
          approvalID,
          decision: "deny",
          source: "abort",
          settledAt
        }
        entry.settledApprovals.set(approvalID, settlement)
        Deferred.doneUnsafe(slot.deferred, Exit.succeed(settlement))
      }
    }
  }

  // Forward reference so idle `<task-notification>` auto-wakeup can invoke `promptSession`
  let triggerAutoWakeupPrompt:
    | ((entry: ManagedEngineSession, wakeupPrompt: string) => void)
    | undefined

  const createSession = Effect.fn("PsionicServer.SessionHost.createSession")(function* (
    request: CreateSessionRequest,
    fallbackDirectory?: string
  ) {
    if (shuttingDown) {
      return yield* new ServerShuttingDownError({
        message: "Server is shutting down and cannot create new sessions"
      })
    }
    const nowMs = yield* Clock.currentTimeMillis
    const rawId = request.sessionID?.trim()
    const id = rawId && rawId.length > 0 ? rawId : nextRandomId("ses", nowMs)
    if (sessions.has(id) || creatingSessionIds.has(id)) {
      return yield* new InvalidRequestError({
        field: "sessionID",
        message: `Session '${id}' already exists`
      })
    }
    creatingSessionIds.add(id)
    const cwd = request.cwd?.trim() || fallbackDirectory || defaultDirectory
    return yield* Effect.gen(function* () {
      const engineScope = yield* Scope.fork(hostScope)
      let managedRef: ManagedEngineSession | undefined
      const userStoppedTaskIds = new Set<string>()
      const baseCompile = options.engineCompileOptions

      const publishSummarySync = (target: ManagedEngineSession): void => {
        const ts = Date.now()
        target.updatedAt = new Date(ts).toISOString()
        feed.publishSync(
          {
            type: "session.updated",
            directory: target.cwd,
            sessionID: target.id,
            data: toSummary(target) as unknown as Record<string, unknown>
          },
          ts
        )
      }

      const engineCtx = yield* Layer.buildWithScope(
        compilePsionicEngineLayer({
          ...baseCompile,
          sessionId: id,
          onForegroundChange: (hasForeground) => {
            baseCompile?.onForegroundChange?.(hasForeground)
            if (managedRef && !shuttingDown && sessions.has(managedRef.id)) {
              publishSummarySync(managedRef)
            }
          },
          onTaskUpdate: (snap) => {
            baseCompile?.onTaskUpdate?.(snap)
            const cur = managedRef
            if (!cur || shuttingDown || !sessions.has(cur.id)) return
            publishSummarySync(cur)
            if (snap.status === "stopped" && cur.userStoppedTaskIds.delete(snap.id)) {
              // User explicitly stopped this task via `/tasks stop`; consume notification silently
              cur.taskRuntime.drainPendingNotifications()
              return
            }
            if (
              options.autoWakeupOnTaskCompletion !== false &&
              cur.status === "idle" &&
              !cur.runner.isActiveSync(cur.id) &&
              cur.taskRuntime.hasPendingNotifications()
            ) {
              const notes = cur.taskRuntime.drainPendingNotifications()
              if (notes.length > 0) {
                triggerAutoWakeupPrompt?.(cur, formatTaskNotificationsBlock(notes))
              }
            }
          }
        }),
        engineScope
      ).pipe(withoutParentSpan)

      const instance = yield* driver.createSession({
        sessionID: id,
        cwd,
        request,
        respawnCount: 0,
        engineContext: engineCtx
      })
      const runner = Context.get(engineCtx, SessionRunner)
      const bus = Context.get(engineCtx, SessionEventBus)
      const taskRuntime = Context.get(engineCtx, TaskRuntimeService)
      const nowIso = new Date(nowMs).toISOString()

      const entry: ManagedEngineSession = {
        id,
        cwd,
        createdAt: nowIso,
        updatedAt: nowIso,
        createRequest: request,
        maxEventBufferSize: Math.max(16, request.maxEventBufferSize ?? defaultBufferSize),
        engineScope,
        engineCtx,
        runner,
        bus,
        taskRuntime,
        userStoppedTaskIds,
        instance,
        status: "idle",
        turns: 0,
        respawnCount: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        nextSeq: 1,
        logBuffer: [],
        logSubscribers: new Set(),
        pendingApprovals: new Map(),
        settledApprovals: new Map()
      }
      managedRef = entry
      sessions.set(id, entry)
      appendLog(entry, "session_created", {}, nowMs)
      const summary = toSummary(entry)
      yield* feed.publish({
        type: "session.created",
        directory: cwd,
        sessionID: id,
        data: summary as unknown as Record<string, unknown>
      })
      return summary
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          creatingSessionIds.delete(id)
        })
      )
    )
  })

  const promptSession = Effect.fn("PsionicServer.SessionHost.promptSession")(function* (
    sessionID: string,
    request: PromptSessionRequest
  ) {
    if (shuttingDown) {
      return yield* new ServerShuttingDownError({
        message: "Server is shutting down and cannot accept new prompts"
      })
    }
    const entry = yield* requireSession(sessionID)
    if (request.prompt.trim().length === 0) {
      return yield* new InvalidRequestError({
        field: "prompt",
        message: "Prompt text must not be empty"
      })
    }

    if (
      request.delivery === "steer" &&
      (entry.status === "running" || entry.status === "waiting_approval")
    ) {
      yield* entry.runner.enqueuePrompt(sessionID, request.prompt, request.metadata)
      return {
        accepted: true as const,
        sessionID: entry.id,
        turnNumber: entry.turns,
        startSeq: entry.nextSeq - 1,
        status: entry.status,
        queued: true
      }
    }

    if (
      entry.status === "running" ||
      entry.status === "waiting_approval" ||
      entry.runner.isActiveSync(sessionID)
    ) {
      return yield* new SessionBusyError({
        sessionID,
        message: `Session '${sessionID}' already has an active turn in progress`
      })
    }

    const nowMs = yield* Clock.currentTimeMillis
    const turnNumber = entry.turns + 1
    entry.turns = turnNumber
    entry.status = "running"
    entry.lastError = undefined
    const turnDone = Deferred.makeUnsafe<void>()
    entry.activeTurnDone = turnDone

    const startEntry = appendLog(
      entry,
      "turn_start",
      {
        turnNumber,
        prompt: request.prompt
      },
      nowMs
    )
    yield* entry.bus.publish({
      sessionId: entry.id,
      kind: "turn.started",
      turnId: `turn_${turnNumber}`,
      payload: { turnNumber, prompt: request.prompt }
    })

    const executeTurn = (promptText: string, currentTurn: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        const { slot, release } = yield* entry.runner.acquireTurnSlot(entry.id)
        slot.setTurnId(`turn_${currentTurn}`)
        const requestApproval = (
          approvalReq: ApprovalPromptInput
        ): Effect.Effect<ApprovalSettlementResult> =>
          Effect.gen(function* () {
            const reqNowMs = yield* Clock.currentTimeMillis
            if (slot.abortController.signal.aborted) {
              return {
                approvalID: approvalReq.approvalID ?? nextRandomId("apr", reqNowMs),
                decision: "deny" as const,
                source: "abort",
                settledAt: new Date(reqNowMs).toISOString()
              }
            }
            const approvalID = approvalReq.approvalID ?? nextRandomId("apr", reqNowMs)
            const snapshot: ApprovalRequestSnapshot = {
              approvalID,
              sessionID: entry.id,
              toolName: approvalReq.toolName,
              summary: approvalReq.summary,
              rawArgs: approvalReq.rawArgs,
              ...(approvalReq.reason !== undefined ? { reason: approvalReq.reason } : {}),
              ...(approvalReq.kind !== undefined ? { kind: approvalReq.kind } : {}),
              createdAt: new Date(reqNowMs).toISOString()
            }
            const deferred = Deferred.makeUnsafe<ApprovalSettlementResult>()
            const pendingSlot: PendingApprovalSlot = {
              snapshot,
              deferred,
              settled: false
            }
            entry.pendingApprovals.set(approvalID, pendingSlot)
            entry.status = "waiting_approval"
            appendLog(
              entry,
              "approval_required",
              {
                turnNumber: currentTurn,
                approvalID,
                approval: snapshot
              },
              reqNowMs
            )
            const onSignalAbort = (): void => {
              if (!pendingSlot.settled) {
                pendingSlot.settled = true
                entry.pendingApprovals.delete(approvalID)
                const abortSettlement: ApprovalSettlementResult = {
                  approvalID,
                  decision: "deny",
                  source: "abort",
                  settledAt: new Date().toISOString()
                }
                entry.settledApprovals.set(approvalID, abortSettlement)
                Deferred.doneUnsafe(deferred, Exit.succeed(abortSettlement))
              }
            }
            slot.abortController.signal.addEventListener("abort", onSignalAbort, { once: true })
            return yield* Deferred.await(deferred).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  slot.abortController.signal.removeEventListener("abort", onSignalAbort)
                })
              )
            )
          })

        const exit = yield* entry.instance
          .runTurn({
            sessionID: entry.id,
            turnNumber: currentTurn,
            prompt: promptText,
            signal: slot.abortController.signal,
            images: request.images,
            metadata: request.metadata,
            emitTurnEvent: (ev) =>
              Clock.currentTimeMillis.pipe(
                Effect.tap((ts) =>
                  Effect.sync(() => {
                    const normalizedEv =
                      typeof ev === "object" && ev !== null && !Array.isArray(ev)
                        ? (ev as Readonly<Record<string, unknown>>)
                        : { value: ev }
                    appendLog(
                      entry,
                      "turn_event",
                      { turnNumber: currentTurn, event: normalizedEv },
                      ts
                    )
                  })
                ),
                Effect.andThen(
                  entry.bus.publish({
                    sessionId: entry.id,
                    kind: "turn.event",
                    turnId: `turn_${currentTurn}`,
                    payload: ev
                  })
                ),
                Effect.asVoid
              ),
            requestApproval
          })
          .pipe(Effect.ensuring(release), Effect.exit)

        const endMs = yield* Clock.currentTimeMillis
        if (slot.abortController.signal.aborted || Exit.hasInterrupts(exit)) {
          if (entry.status !== "stopped") {
            entry.status = "stopped"
          }
          appendLog(entry, "turn_aborted", { turnNumber: currentTurn }, endMs)
          yield* entry.bus.publish({
            sessionId: entry.id,
            kind: "turn.aborted",
            turnId: `turn_${currentTurn}`,
            payload: { turnNumber: currentTurn }
          })
          return
        }

        if (Exit.isFailure(exit)) {
          const squashed = Cause.squash(exit.cause)
          const msg = squashed instanceof Error ? squashed.message : String(squashed)
          entry.status = "error"
          entry.lastError = msg
          appendLog(entry, "turn_error", { turnNumber: currentTurn, error: msg }, endMs)
          yield* entry.bus.publish({
            sessionId: entry.id,
            kind: "turn.failed",
            turnId: `turn_${currentTurn}`,
            payload: { turnNumber: currentTurn, error: msg }
          })
          return
        }

        if (exit.value.usage) {
          entry.totalInputTokens += exit.value.usage.inputTokens
          entry.totalOutputTokens += exit.value.usage.outputTokens
        }
        entry.status = "idle"
        appendLog(entry, "turn_complete", { turnNumber: currentTurn }, endMs)
        yield* entry.bus.publish({
          sessionId: entry.id,
          kind: "turn.completed",
          turnId: `turn_${currentTurn}`,
          payload: { turnNumber: currentTurn, usage: exit.value.usage }
        })

        // Drain any steered prompts queued while this turn ran
        const queued = yield* entry.runner.drainQueuedPrompts(entry.id)
        if (queued.length > 0 && !shuttingDown) {
          const combined = queued.map((q) => q.prompt).join("\n")
          const nextTurn = entry.turns + 1
          entry.turns = nextTurn
          entry.status = "running"
          const steerMs = yield* Clock.currentTimeMillis
          appendLog(entry, "turn_start", { turnNumber: nextTurn, prompt: combined }, steerMs)
          yield* executeTurn(combined, nextTurn)
          return
        }

        // Drain any `<task-notification>` that arrived right as the turn transitioned to idle
        if (
          options.autoWakeupOnTaskCompletion !== false &&
          !shuttingDown &&
          entry.taskRuntime.hasPendingNotifications()
        ) {
          const notes = entry.taskRuntime.drainPendingNotifications()
          if (notes.length > 0) {
            const wakeupPrompt = formatTaskNotificationsBlock(notes)
            const nextTurn = entry.turns + 1
            entry.turns = nextTurn
            entry.status = "running"
            const wakeMs = yield* Clock.currentTimeMillis
            appendLog(entry, "turn_start", { turnNumber: nextTurn, prompt: wakeupPrompt }, wakeMs)
            yield* entry.bus.publish({
              sessionId: entry.id,
              kind: "turn.started",
              turnId: `turn_${nextTurn}`,
              payload: { turnNumber: nextTurn, prompt: wakeupPrompt }
            })
            yield* executeTurn(wakeupPrompt, nextTurn)
          }
        }
      })

    yield* entry.runner.forkBackground(
      `session.turn.${entry.id}.${turnNumber}`,
      executeTurn(request.prompt, turnNumber).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (entry.activeTurnDone === turnDone) {
              entry.activeTurnDone = undefined
            }
            Deferred.doneUnsafe(turnDone, Exit.void)
          })
        )
      )
    )

    if (request.wait === true) {
      yield* Deferred.await(turnDone)
    }

    return {
      accepted: true as const,
      sessionID: entry.id,
      turnNumber,
      startSeq: startEntry.seq,
      status: entry.status
    }
  })

  triggerAutoWakeupPrompt = (entry, wakeupPrompt) => {
    Effect.runForkWith(ambientCtx)(
      promptSession(entry.id, {
        prompt: wakeupPrompt,
        metadata: { source: "task-notification", autoWakeup: true }
      }).pipe(Effect.ignore)
    )
  }

  const settleApproval = Effect.fn("PsionicServer.SessionHost.settleApproval")(function* (
    sessionID: string,
    approvalID: string,
    request: SettleApprovalRequest
  ) {
    const entry = yield* requireSession(sessionID)
    const nowMs = yield* Clock.currentTimeMillis
    const settledAt = new Date(nowMs).toISOString()

    const alreadySettled = entry.settledApprovals.get(approvalID)
    if (alreadySettled && options.plantBug !== "allow-double-approval") {
      return yield* new ApprovalAlreadySettledError({
        sessionID,
        approvalID,
        settledDecision: alreadySettled.decision,
        message: `Approval '${approvalID}' on session '${sessionID}' was already settled (${alreadySettled.decision})`
      })
    }

    const pending = entry.pendingApprovals.get(approvalID)
    if (!pending) {
      if (alreadySettled && options.plantBug === "allow-double-approval") {
        // Planted bug path: falsely returns 200 OK on already-settled approval!
        return {
          ok: true as const,
          sessionID,
          approvalID,
          decision: request.decision,
          settledAt
        }
      }
      return yield* new ApprovalNotFoundError({
        sessionID,
        approvalID,
        message: `Approval '${approvalID}' not found on session '${sessionID}'`
      })
    }

    if (options.plantBug !== "allow-double-approval") {
      pending.settled = true
      entry.pendingApprovals.delete(approvalID)
    }
    const settlement: ApprovalSettlementResult = {
      approvalID,
      decision: request.decision,
      source: request.source ?? "psionic-client",
      ...(request.feedback !== undefined ? { feedback: request.feedback } : {}),
      ...(request.answers !== undefined ? { answers: request.answers } : {}),
      settledAt
    }
    entry.settledApprovals.set(approvalID, settlement)
    if (entry.pendingApprovals.size === 0 && entry.status === "waiting_approval") {
      entry.status = "running"
    }
    appendLog(
      entry,
      "approval_resolved",
      {
        approvalID,
        decision: request.decision,
        decisionSource: settlement.source
      },
      nowMs
    )
    Deferred.doneUnsafe(pending.deferred, Exit.succeed(settlement))

    return {
      ok: true as const,
      sessionID,
      approvalID,
      decision: request.decision,
      settledAt
    }
  })

  const backgroundSession = Effect.fn("PsionicServer.SessionHost.backgroundSession")(function* (
    sessionID: string
  ) {
    const entry = yield* requireSession(sessionID)
    const promoted: ReadonlyArray<PromotedTaskSummary> = entry.instance.promoteForegroundTasks
      ? yield* entry.instance.promoteForegroundTasks()
      : yield* entry.taskRuntime.promoteAllForegroundTasksEffect()
    const nowMs = yield* Clock.currentTimeMillis
    entry.updatedAt = new Date(nowMs).toISOString()
    const summary = toSummary(entry)
    yield* feed.publish({
      type: "session.updated",
      directory: entry.cwd,
      sessionID: entry.id,
      data: summary as unknown as Record<string, unknown>
    })
    return {
      sessionID: entry.id,
      promoted,
      session: summary
    }
  })

  const listSessionTasks = Effect.fn("PsionicServer.SessionHost.listSessionTasks")(function* (
    sessionID: string,
    query?: {
      readonly taskID?: string | undefined
      readonly maxBytes?: number | undefined
    }
  ) {
    const entry = yield* requireSession(sessionID)
    if (entry.instance.listTasks) {
      const custom = yield* entry.instance.listTasks(query)
      return {
        sessionID: entry.id,
        ...custom
      }
    }
    const tasks = entry.taskRuntime.listTasks().map(toSessionTaskSummary)
    let outputDelta: SessionTaskOutputDeltaInfo | undefined
    const targetTaskId = query?.taskID?.trim()
    if (targetTaskId && targetTaskId.length > 0) {
      const delta = entry.taskRuntime.readTaskOutputDelta(
        targetTaskId,
        Math.max(256, Math.min(262_144, query?.maxBytes ?? 65_536))
      )
      if (delta) {
        outputDelta = {
          taskId: delta.taskId,
          content: delta.content,
          offset: delta.offset,
          nextOffset: delta.nextOffset,
          totalSize: delta.totalSize,
          eof: delta.eof
        }
      }
    }
    return {
      sessionID: entry.id,
      hasForegroundTask:
        entry.instance.getHasForegroundTask?.() ?? entry.taskRuntime.hasForegroundTask(),
      runningBackgroundBashCount:
        entry.instance.getRunningBackgroundBashCount?.() ??
        entry.taskRuntime.getRunningBackgroundBashCount(),
      tasks,
      ...(outputDelta !== undefined ? { outputDelta } : {})
    }
  })

  const stopSessionTask = Effect.fn("PsionicServer.SessionHost.stopSessionTask")(function* (
    sessionID: string,
    taskID: string
  ) {
    const entry = yield* requireSession(sessionID)
    const cleanTaskId = taskID.trim()
    if (cleanTaskId.length === 0) {
      return yield* new InvalidRequestError({
        field: "taskID",
        message: "taskID must not be empty"
      })
    }
    entry.userStoppedTaskIds.add(cleanTaskId)
    if (entry.instance.stopTask) {
      const custom = yield* entry.instance.stopTask(cleanTaskId)
      const nowMs = yield* Clock.currentTimeMillis
      entry.updatedAt = new Date(nowMs).toISOString()
      const summary = toSummary(entry)
      yield* feed.publish({
        type: "session.updated",
        directory: entry.cwd,
        sessionID: entry.id,
        data: summary as unknown as Record<string, unknown>
      })
      return {
        ok: custom.ok,
        sessionID: entry.id,
        taskID: cleanTaskId,
        ...(custom.task !== undefined ? { task: custom.task } : {}),
        ...(custom.error !== undefined ? { error: custom.error } : {}),
        session: summary
      }
    }
    const stopped = yield* entry.taskRuntime.stopTask(cleanTaskId)
    entry.userStoppedTaskIds.delete(cleanTaskId)
    const nowMs = yield* Clock.currentTimeMillis
    entry.updatedAt = new Date(nowMs).toISOString()
    const summary = toSummary(entry)
    yield* feed.publish({
      type: "session.updated",
      directory: entry.cwd,
      sessionID: entry.id,
      data: summary as unknown as Record<string, unknown>
    })
    return {
      ok: stopped.ok,
      sessionID: entry.id,
      taskID: cleanTaskId,
      ...(stopped.task !== undefined ? { task: toSessionTaskSummary(stopped.task) } : {}),
      ...(stopped.error !== undefined ? { error: stopped.error } : {}),
      session: summary
    }
  })

  const executeSessionCommand = Effect.fn("PsionicServer.SessionHost.executeSessionCommand")(
    function* (sessionID: string, request: ExecuteSessionCommandRequest) {
      const entry = yield* requireSession(sessionID)
      const cmdName = request.command.trim().replace(/^\/+/, "").toLowerCase()
      if (cmdName.length === 0) {
        return yield* new InvalidRequestError({
          field: "command",
          message: "Command name must not be empty"
        })
      }
      if (
        (cmdName === "clear" || cmdName === "compact" || cmdName === "rewind") &&
        (entry.status === "running" || entry.status === "waiting_approval")
      ) {
        return yield* new SessionBusyError({
          sessionID,
          message: `Cannot run '/${cmdName}' while session '${sessionID}' has an active turn`
        })
      }
      if (entry.instance.executeCommand) {
        const res = yield* entry.instance.executeCommand(request)
        if (res.kind === "clear") {
          entry.turns = 0
        }
        const nowMs = yield* Clock.currentTimeMillis
        entry.updatedAt = new Date(nowMs).toISOString()
        const summary = toSummary(entry)
        yield* feed.publish({
          type: "session.updated",
          directory: entry.cwd,
          sessionID: entry.id,
          data: summary as unknown as Record<string, unknown>
        })
        return {
          ...res,
          session: summary
        }
      }
      if (cmdName === "tasks") {
        return {
          ok: true,
          kind: "tasks",
          output: entry.taskRuntime.formatTaskList(),
          session: toSummary(entry)
        }
      }
      return yield* new InvalidRequestError({
        field: "command",
        message: `Command '${request.command}' is not supported by this session`
      })
    }
  )

  const getSessionSnapshot = Effect.fn("PsionicServer.SessionHost.getSessionSnapshot")(function* (
    sessionID: string
  ) {
    const entry = yield* requireSession(sessionID)
    const summary = toSummary(entry)
    if (entry.instance.getStateSnapshot) {
      const snap = yield* entry.instance.getStateSnapshot()
      return {
        session: summary,
        ...snap
      }
    }
    return {
      session: summary,
      history: [],
      turnSnapshots: [],
      slashCommands: []
    }
  })

  const abortSession = Effect.fn("PsionicServer.SessionHost.abortSession")(function* (
    sessionID: string,
    request?: AbortSessionRequest
  ) {
    const entry = yield* requireSession(sessionID)
    const nowMs = yield* Clock.currentTimeMillis
    const reason = request?.reason ?? "user"
    denyAllPendingApprovals(entry, nowMs)
    const interrupted = yield* entry.runner.interrupt(entry.id, reason)
    if (request?.stopSession !== false) {
      entry.status = "stopped"
    } else if (interrupted) {
      entry.status = "idle"
    }
    if (entry.activeTurnDone) {
      yield* Deferred.await(entry.activeTurnDone).pipe(
        Effect.timeoutOption(Duration.seconds(2)),
        Effect.ignore
      )
    }
    if (request?.stopSession === false && entry.status === "stopped") {
      entry.status = "idle"
    }
    if (request?.stopSession !== false) {
      appendLog(entry, "session_stopped", {}, yield* Clock.currentTimeMillis)
    }
    const summary = toSummary(entry)
    yield* feed.publish({
      type: request?.stopSession === false ? "session.updated" : "session.stopped",
      directory: entry.cwd,
      sessionID: entry.id,
      data: summary as unknown as Record<string, unknown>
    })
    return { interrupted, session: summary }
  })

  const respawnSession = Effect.fn("PsionicServer.SessionHost.respawnSession")(function* (
    sessionID: string
  ) {
    if (shuttingDown) {
      return yield* new ServerShuttingDownError({ message: "Server is shutting down" })
    }
    const entry = yield* requireSession(sessionID)
    denyAllPendingApprovals(entry)
    yield* entry.runner.interrupt(entry.id, "respawn").pipe(Effect.ignore)
    if (entry.instance.dispose) {
      yield* entry.instance.dispose().pipe(Effect.ignore)
    }
    const nextRespawn = entry.respawnCount + 1
    const freshInstance = yield* driver
      .createSession({
        sessionID: entry.id,
        cwd: entry.cwd,
        request: entry.createRequest,
        respawnCount: nextRespawn,
        engineContext: entry.engineCtx
      })
      .pipe(Effect.orDie)
    entry.instance = freshInstance
    entry.respawnCount = nextRespawn
    entry.status = "idle"
    entry.lastError = undefined
    const nowMs = yield* Clock.currentTimeMillis
    appendLog(entry, "session_respawned", { respawnCount: nextRespawn }, nowMs)
    const summary = toSummary(entry)
    yield* feed.publish({
      type: "session.respawned",
      directory: entry.cwd,
      sessionID: entry.id,
      data: summary as unknown as Record<string, unknown>
    })
    return summary
  })

  const rewindSession = Effect.fn("PsionicServer.SessionHost.rewindSession")(function* (
    sessionID: string,
    request: RewindSessionRequest
  ) {
    const entry = yield* requireSession(sessionID)
    if (entry.status === "running" || entry.status === "waiting_approval") {
      return yield* new SessionBusyError({
        sessionID,
        message: `Cannot rewind session '${sessionID}' while a turn is active`
      })
    }
    if (!entry.instance.rewind) {
      return {
        ok: false,
        sessionID,
        rewoundTurns: 0,
        message: "Rewind is not supported by this session backend",
        session: toSummary(entry)
      }
    }
    const res = yield* entry.instance.rewind(request)
    if (res.ok && res.rewoundTurns > 0) {
      entry.turns = Math.max(0, entry.turns - res.rewoundTurns)
      const nowMs = yield* Clock.currentTimeMillis
      appendLog(entry, "session_rewound", { rewoundTurns: res.rewoundTurns }, nowMs)
    }
    return {
      ok: res.ok,
      sessionID,
      rewoundTurns: res.rewoundTurns,
      message: res.message,
      session: toSummary(entry)
    }
  })

  const configureSession = Effect.fn("PsionicServer.SessionHost.configureSession")(function* (
    sessionID: string,
    request: ConfigureSessionRequest
  ) {
    const entry = yield* requireSession(sessionID)
    const hasEndpointField =
      request.model !== undefined ||
      request.provider !== undefined ||
      request.baseUrl !== undefined ||
      request.protocol !== undefined ||
      request.contextLimit !== undefined
    if (hasEndpointField) {
      const m = request.model !== undefined ? request.model.trim() : undefined
      if (request.model !== undefined && !m) {
        return yield* new InvalidRequestError({ field: "model", message: "Empty model" })
      }
      const b = request.baseUrl !== undefined ? request.baseUrl.trim() : undefined
      if (request.baseUrl !== undefined && !b) {
        return yield* new InvalidRequestError({ field: "baseUrl", message: "Empty baseUrl" })
      }
      const p = request.provider !== undefined ? request.provider.trim() : undefined
      const proto = request.protocol !== undefined ? request.protocol.trim() : undefined
      if (entry.instance.setEndpoint) {
        entry.instance.setEndpoint({
          ...(m !== undefined ? { model: m } : {}),
          ...(p ? { provider: p } : {}),
          ...(b !== undefined ? { baseUrl: b } : {}),
          ...(proto ? { protocol: proto } : {}),
          ...(request.contextLimit !== undefined ? { contextLimit: request.contextLimit } : {})
        })
      } else if (m !== undefined) {
        entry.instance.setModel?.(m)
      }
    }
    if (request.permissionMode !== undefined) {
      const pm = request.permissionMode.trim()
      if (!pm) {
        return yield* new InvalidRequestError({
          field: "permissionMode",
          message: "Empty permissionMode"
        })
      }
      entry.instance.setPermissionMode?.(pm)
    }
    if (request.reasoningEffort !== undefined) {
      entry.instance.setReasoningEffort?.(request.reasoningEffort.trim())
    }
    if (request.title !== undefined) {
      entry.instance.setTitle?.(request.title)
    }
    const nowMs = yield* Clock.currentTimeMillis
    entry.updatedAt = new Date(nowMs).toISOString()
    const summary = toSummary(entry)
    yield* feed.publish({
      type: "session.updated",
      directory: entry.cwd,
      sessionID: entry.id,
      data: summary as unknown as Record<string, unknown>
    })
    return summary
  })

  const removeSession = Effect.fn("PsionicServer.SessionHost.removeSession")(function* (
    sessionID: string
  ) {
    const entry = yield* requireSession(sessionID)
    sessions.delete(sessionID)
    denyAllPendingApprovals(entry)
    yield* entry.runner.interrupt(entry.id, "teardown").pipe(Effect.ignore)
    for (const q of [...entry.logSubscribers]) {
      entry.logSubscribers.delete(q)
      yield* Queue.end(q).pipe(Effect.ignore)
    }
    if (entry.instance.dispose) {
      yield* entry.instance.dispose().pipe(Effect.ignore)
    }
    yield* Scope.close(entry.engineScope, Exit.void).pipe(Effect.ignore)
    yield* feed.publish({
      type: "session.removed",
      directory: entry.cwd,
      sessionID,
      data: { sessionID }
    })
    return { removed: true as const, sessionID }
  })

  const followSessionLog = Effect.fn("PsionicServer.SessionHost.followSessionLog")(function* (
    sessionID: string,
    queryOptions = {}
  ) {
    const entry = yield* requireSession(sessionID)
    const rawAfter = queryOptions.after ?? 0
    if (!Number.isFinite(rawAfter) || rawAfter < 0) {
      return yield* new InvalidRequestError({
        field: "after",
        message: "Query parameter 'after' must be a non-negative integer"
      })
    }
    const afterSeq = Math.floor(rawAfter)
    const follow = queryOptions.follow === true

    if (!follow) {
      let replay =
        options.plantBug === "skip-after-seq-filter"
          ? [...entry.logBuffer]
          : entry.logBuffer.filter((item) => item.seq > afterSeq)
      if (
        queryOptions.limit !== undefined &&
        queryOptions.limit > 0 &&
        replay.length > queryOptions.limit
      ) {
        replay = replay.slice(replay.length - queryOptions.limit)
      }
      return Stream.fromIterable(replay)
    }

    // Atomic snapshot + live queue registration so zero events can slip between replay and live!
    let replaySlice: ReadonlyArray<SessionLogEntry> = []
    const liveQueue = yield* Effect.acquireRelease(
      Queue.unbounded<SessionLogEntry, Cause.Done>().pipe(
        Effect.tap((q) =>
          Effect.sync(() => {
            replaySlice =
              options.plantBug === "skip-after-seq-filter"
                ? [...entry.logBuffer]
                : entry.logBuffer.filter((item) => item.seq > afterSeq)
            entry.logSubscribers.add(q)
          })
        )
      ),
      (q) =>
        Effect.sync(() => {
          entry.logSubscribers.delete(q)
        }).pipe(Effect.andThen(Queue.end(q)), Effect.ignore)
    )

    let highWater =
      replaySlice.length > 0 ? replaySlice[replaySlice.length - 1]!.seq : afterSeq

    const liveDeduped = Stream.fromQueue(liveQueue).pipe(
      Stream.filter((item) => {
        if (options.plantBug === "skip-after-seq-filter") return true
        if (item.seq <= highWater) return false
        highWater = item.seq
        return true
      })
    )

    return Stream.fromIterable(replaySlice).pipe(Stream.concat(liveDeduped))
  })

  const beginShutdown = Effect.fn("PsionicServer.SessionHost.beginShutdown")(function* (
    deadlineMs = defaultDeadlineMs
  ) {
    if (shuttingDown) return
    shuttingDown = true
    const doneTracking = Teardown.track("psionic-session-host-shutdown")
    yield* feed
      .publish({
        type: "server.shutting_down",
        data: { serverId, deadlineMs }
      })
      .pipe(Effect.ignore)

    const allEntries = [...sessions.values()]
    yield* Effect.forEach(
      allEntries,
      (entry) =>
        Effect.gen(function* () {
          denyAllPendingApprovals(entry)
          yield* entry.runner.interrupt(entry.id, "teardown").pipe(Effect.ignore)
          yield* entry.runner.awaitIdle(entry.id).pipe(Effect.ignore)
          for (const q of [...entry.logSubscribers]) {
            entry.logSubscribers.delete(q)
            yield* Queue.end(q).pipe(Effect.ignore)
          }
          if (entry.instance.dispose) {
            yield* entry.instance.dispose().pipe(Effect.ignore)
          }
          yield* Scope.close(entry.engineScope, Exit.void).pipe(Effect.ignore)
        }),
      { concurrency: "unbounded", discard: true }
    ).pipe(
      Effect.timeoutOption(Duration.millis(deadlineMs)),
      Effect.ensuring(
        Effect.sync(() => {
          sessions.clear()
          doneTracking()
        })
      ),
      Effect.ignore
    )

    yield* feed.closeAll()
    if (options.onShutdownRequested) {
      yield* options.onShutdownRequested().pipe(Effect.ignore)
    }
  })

  yield* Effect.addFinalizer(() => beginShutdown(defaultDeadlineMs))

  return SessionHost.of({
    serverId,
    version,
    health: () =>
      Clock.currentTimeMillis.pipe(
        Effect.map((nowMs) => {
          let activeSessions = 0
          for (const entry of sessions.values()) {
            if (entry.status === "running" || entry.status === "waiting_approval") {
              activeSessions += 1
            }
          }
          return {
            id: serverId,
            version,
            pid,
            startedAt: startedAtIso,
            activeSessions,
            totalSessions: sessions.size,
            uptimeMs: Math.max(0, nowMs - startedAtMs)
          }
        })
      ),
    isShuttingDown: () => shuttingDown,
    beginShutdown,
    listSessions: (query) =>
      Effect.gen(function* () {
        const dirFilter = query?.directory?.trim()
        const active = [...sessions.values()]
          .filter((s) => (dirFilter ? s.cwd === dirFilter : true))
          .map(toSummary)
        if (!query?.includeCatalog || !driver.listPersistedSessions) {
          return active
        }
        const persisted = yield* driver.listPersistedSessions(dirFilter).pipe(
          Effect.orElseSucceed((): ReadonlyArray<SessionSummaryInfo> => [])
        )
        const activeIds = new Set(active.map((s) => s.id))
        return [...active, ...persisted.filter((p) => !activeIds.has(p.id))]
      }),
    createSession,
    getSession: (sessionID) => requireSession(sessionID).pipe(Effect.map(toSummary)),
    getRawSession: (sessionID) => sessions.get(sessionID)?.instance.raw,
    removeSession,
    promptSession,
    abortSession,
    respawnSession,
    rewindSession,
    configureSession,
    settleApproval,
    backgroundSession,
    listSessionTasks,
    stopSessionTask,
    executeSessionCommand,
    getSessionSnapshot,
    followSessionLog,
    pendingApprovalsSnapshot: (sessionID) => {
      const entry = sessions.get(sessionID)
      return entry ? [...entry.pendingApprovals.values()].map((p) => p.snapshot) : []
    }
  })
})

export const makeSessionHostLayer = (
  options: SessionHostOptions = {}
): Layer.Layer<SessionHost, never, EventFeed> =>
  Layer.effect(SessionHost, makeSessionHost(options))
