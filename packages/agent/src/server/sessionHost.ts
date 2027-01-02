/**
 * `SessionHost` Effect v4 service orchestrating `PsionicEngine` (`SessionRunner` +
 * `SessionEventBus` + `TaskRuntimeService`), SQLite-persisted sessions/events/approvals/receipts
 * (`#15034`), sequenced Tier 2 session logs (`after=<seq>&follow=true`), single-winner approval
 * settlement (`409 ApprovalAlreadySettledError`), `Ctrl+B` foreground promotion (`/background`),
 * `/tasks`, and idle `<task-notification>` auto-wakeup.
 */
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import { Teardown, withoutParentSpan } from "@openagentsinc/shared/effect"
import {
  compilePsionicEngineLayer,
  formatTaskNotificationsBlock,
  SessionEventBus,
  SessionRunner,
  TaskRuntimeService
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
  SettleApprovalRequest
} from "../protocol/session.ts"
import { makePsionicEngineSessionDriver } from "./defaultDriver.ts"
import {
  makeDefaultExternalSessionDrivers,
  resolveCatalogNativeDriverSpec
} from "./drivers/index.ts"
import type { ExternalHarnessName } from "./externalHarnessCatalog.ts"
import { EventFeed } from "./eventFeed.ts"
import {
  buildLogEntryInMemory,
  extractClientMessageId,
  makeSqliteSessionHostStore,
  noopSessionHostStore,
  rehydrateBootSessionsEffect,
  syncMetadataFromInstance,
  toManagedSessionSummary,
  toPersistedSessionStateRow,
  toSessionTaskSummary,
  type DaemonCommandReceiptRecord,
  type HydratedSessionRuntime,
  type ManagedEngineSession,
  type PendingApprovalSlot,
  type PersistedDaemonSessionRow
} from "./sessionHostStore.ts"
import {
  DEFAULT_SESSION_TITLE,
  deriveFallbackSessionTitle,
  isPlaceholderSessionTitle,
  sanitizeGeneratedSessionTitle
} from "./sessionTitle.ts"
import type {
  ApprovalPromptInput,
  ApprovalSettlementResult,
  PsionicSessionDriver,
  SessionHostOptions,
  SessionHostShape
} from "./sessionTypes.ts"

export type SessionTriageState = "active" | "snoozed" | "settled" | "archived"

export interface SessionSummaryMetadata {
  readonly gitBranch?: string | undefined
  readonly diffAdditions?: number | undefined
  readonly diffDeletions?: number | undefined
  readonly runStartedAtMs?: number | undefined
  readonly triageState?: SessionTriageState | undefined
  readonly snoozedUntilMs?: number | undefined
}

export type SessionSummaryWithMetadata = SessionSummaryInfo & SessionSummaryMetadata

export const DEFAULT_SESSION_LOG_BUFFER_SIZE = 4_096
export const DEFAULT_SHUTDOWN_DEADLINE_MS = 10_000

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

export const makeSessionHost = Effect.fn("PsionicServer.SessionHost.make")(function* (
  options: SessionHostOptions = {}
) {
  const feed = yield* EventFeed
  const hostScope = yield* Scope.Scope
  const ambientCtx = yield* Effect.context<never>()
  const startedAtMs = yield* Clock.currentTimeMillis
  const startedAtIso = new Date(startedAtMs).toISOString()
  const serverId = options.serverId ?? nextRandomId("srv", startedAtMs)
  const version = options.version ?? "0.5.1"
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
  const defaultDriver = options.driver ?? makePsionicEngineSessionDriver()
  const externalDrivers: Readonly<Record<string, PsionicSessionDriver>> = {
    ...makeDefaultExternalSessionDrivers(),
    ...options.drivers
  }
  const resolveDriver = (driverKind: string): PsionicSessionDriver =>
    driverKind === "psionic" ? defaultDriver : (externalDrivers[driverKind] ?? defaultDriver)

  // Register SQLite store finalizer BEFORE `beginShutdown` so LIFO scope close flushes active turns first.
  const store =
    options.stateDbPath === false
      ? noopSessionHostStore
      : yield* makeSqliteSessionHostStore(options.stateDbPath ?? ":memory:")

  const sessions = new Map<string, ManagedEngineSession>()
  const sessionSummaryMetadata = new Map<string, SessionSummaryMetadata>()
  const creatingSessionIds = new Set<string>()
  let shuttingDown = false

  const toPersistedRow = (entry: ManagedEngineSession): PersistedDaemonSessionRow =>
    toPersistedSessionStateRow(entry, defaultBufferSize)

  const toSummary = (entry: ManagedEngineSession): SessionSummaryWithMetadata => {
    const base = toManagedSessionSummary(entry)
    const meta = sessionSummaryMetadata.get(entry.id)
    if (!meta) return base
    return {
      ...base,
      ...(meta.gitBranch !== undefined ? { gitBranch: meta.gitBranch } : {}),
      ...(meta.diffAdditions !== undefined ? { diffAdditions: meta.diffAdditions } : {}),
      ...(meta.diffDeletions !== undefined ? { diffDeletions: meta.diffDeletions } : {}),
      ...(meta.runStartedAtMs !== undefined ? { runStartedAtMs: meta.runStartedAtMs } : {}),
      ...(meta.triageState !== undefined ? { triageState: meta.triageState } : {}),
      ...(meta.snoozedUntilMs !== undefined ? { snoozedUntilMs: meta.snoozedUntilMs } : {})
    }
  }

  const broadcastLogEntry = (
    entry: ManagedEngineSession,
    logItem: SessionLogEntry,
    nowMs: number
  ): void => {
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
  }

  const appendLog = (
    entry: ManagedEngineSession,
    type: SessionLogEventType,
    extra: Omit<SessionLogEntry, "seq" | "sessionID" | "timestamp" | "type"> = {},
    nowMs = Date.now(),
    patch?: {
      readonly status?: SessionStatus | undefined
      readonly lastError?: string | null | undefined
      readonly inputTokensDelta?: number | undefined
      readonly outputTokensDelta?: number | undefined
      readonly respawnCount?: number | undefined
      readonly turns?: number | undefined
    }
  ): Effect.Effect<SessionLogEntry> =>
    Effect.uninterruptible(
      entry.logMutex.withPermits(1)(
        Effect.gen(function* () {
          if (patch?.inputTokensDelta) {
            entry.totalInputTokens += patch.inputTokensDelta
          }
          if (patch?.outputTokensDelta) {
            entry.totalOutputTokens += patch.outputTokensDelta
          }
          if (patch?.respawnCount !== undefined) {
            entry.respawnCount = patch.respawnCount
          }
          if (patch?.turns !== undefined) {
            entry.turns = patch.turns
          }
          if (patch?.status !== undefined) {
            entry.status = patch.status
          }
          if (patch?.lastError !== undefined) {
            entry.lastError = patch.lastError ?? undefined
          }
          const logItem = buildLogEntryInMemory(entry, type, extra, nowMs)
          yield* store.appendEvent({
            session: toPersistedRow(entry),
            entry: logItem,
            maxEventBufferSize: entry.maxEventBufferSize
          })
          broadcastLogEntry(entry, logItem, nowMs)
          return logItem
        })
      )
    )

  // Startup rehydration (`O(1)` memory per session; lazy `PsionicSessionInstance` hydration)
  yield* rehydrateBootSessionsEffect({
    store,
    sessions,
    defaultBufferSize,
    startedAtMs,
    startedAtIso
  })

  const applyAutoTitle = (entry: ManagedEngineSession, nextTitle: string) =>
    Effect.gen(function* () {
      if (shuttingDown || !sessions.has(entry.id)) return
      if (!isPlaceholderSessionTitle(entry.title)) return
      if (isPlaceholderSessionTitle(nextTitle)) return
      entry.title = nextTitle
      entry.createRequest = { ...entry.createRequest, title: nextTitle }
      entry.hydrated?.instance.setTitle?.(nextTitle)
      const nowMs = yield* Clock.currentTimeMillis
      entry.updatedAt = new Date(nowMs).toISOString()
      yield* store.upsertSession(toPersistedRow(entry)).pipe(Effect.ignore)
      const summary = toSummary(entry)
      yield* feed
        .publish({
          type: "session.updated",
          directory: entry.cwd,
          sessionID: entry.id,
          data: summary as unknown as Record<string, unknown>
        })
        .pipe(Effect.ignore)
    })

  const resolveAutoTitleForPrompt = (entry: ManagedEngineSession, prompt: string) =>
    Effect.gen(function* () {
      const targetDriver = resolveDriver(entry.driverKind)
      const generated = targetDriver.generateSessionTitle
        ? yield* targetDriver
            .generateSessionTitle({
              sessionID: entry.id,
              prompt,
              cwd: entry.cwd,
              model: entry.model,
              provider: entry.provider
            })
            .pipe(Effect.orElseSucceed(() => undefined))
        : undefined
      const sanitized = generated ? sanitizeGeneratedSessionTitle(generated) : null
      return sanitized ?? deriveFallbackSessionTitle(prompt)
    })

  const scheduleAutoTitleForPrompt = (entry: ManagedEngineSession, prompt: string) =>
    Effect.gen(function* () {
      if (shuttingDown || entry.autoTitleScheduled) return
      if (!isPlaceholderSessionTitle(entry.title)) {
        entry.autoTitleScheduled = true
        return
      }
      const trimmedPrompt = prompt.trim()
      if (trimmedPrompt.length === 0) return
      entry.autoTitleScheduled = true
      yield* resolveAutoTitleForPrompt(entry, trimmedPrompt).pipe(
        Effect.flatMap((nextTitle) => applyAutoTitle(entry, nextTitle)),
        Effect.ignore,
        Effect.forkIn(hostScope)
      )
    })

  // Backfill any persisted placeholder-titled sessions (`Psionic Code Desktop`, etc.) from their first turn prompt
  const placeholderBootCandidates: Array<{
    readonly entry: ManagedEngineSession
    readonly firstPrompt: string
  }> = []
  for (const entry of sessions.values()) {
    if (!isPlaceholderSessionTitle(entry.title)) continue
    const firstTurnStart = entry.logBuffer.find(
      (ev) => ev.type === "turn_start" && typeof ev.prompt === "string" && ev.prompt.trim().length > 0
    )
    if (firstTurnStart?.prompt) {
      placeholderBootCandidates.push({ entry, firstPrompt: firstTurnStart.prompt.trim() })
    }
  }
  if (placeholderBootCandidates.length > 0) {
    placeholderBootCandidates.sort((a, b) => b.entry.updatedAt.localeCompare(a.entry.updatedAt))
    const llmBackfillSlice = placeholderBootCandidates.slice(0, 24)
    const fastFallbackSlice = placeholderBootCandidates.slice(24)
    for (const item of fastFallbackSlice) {
      item.entry.autoTitleScheduled = true
      const fallback = deriveFallbackSessionTitle(item.firstPrompt)
      if (!isPlaceholderSessionTitle(fallback)) {
        item.entry.title = fallback
        item.entry.createRequest = { ...item.entry.createRequest, title: fallback }
        yield* store.upsertSession(toPersistedRow(item.entry)).pipe(Effect.ignore)
      }
    }
    if (llmBackfillSlice.length > 0) {
      for (const item of llmBackfillSlice) {
        item.entry.autoTitleScheduled = true
      }
      yield* Effect.forEach(
        llmBackfillSlice,
        (item) =>
          resolveAutoTitleForPrompt(item.entry, item.firstPrompt).pipe(
            Effect.flatMap((nextTitle) => applyAutoTitle(item.entry, nextTitle)),
            Effect.ignore
          ),
        { concurrency: 1, discard: true }
      ).pipe(Effect.forkIn(hostScope))
    }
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

  const buildEngineRuntimeForSession = (
    sessionId: string,
    getManaged: () => ManagedEngineSession | undefined
  ) =>
    Effect.gen(function* () {
      const engineScope = yield* Scope.fork(hostScope)
      const baseCompile = options.engineCompileOptions
      const engineCtx = yield* Layer.buildWithScope(
        compilePsionicEngineLayer({
          ...baseCompile,
          sessionId,
          onForegroundChange: (hasForeground) => {
            baseCompile?.onForegroundChange?.(hasForeground)
            const cur = getManaged()
            if (cur && !shuttingDown && sessions.has(cur.id)) {
              publishSummarySync(cur)
            }
          },
          onTaskUpdate: (snap) => {
            baseCompile?.onTaskUpdate?.(snap)
            const cur = getManaged()
            if (!cur || !cur.hydrated || shuttingDown || !sessions.has(cur.id)) return
            publishSummarySync(cur)
            if (snap.status === "stopped" && cur.userStoppedTaskIds.delete(snap.id)) {
              cur.hydrated.taskRuntime.drainPendingNotifications()
              return
            }
            if (
              options.autoWakeupOnTaskCompletion !== false &&
              cur.status === "idle" &&
              !cur.hydrated.runner.isActiveSync(cur.id) &&
              cur.hydrated.taskRuntime.hasPendingNotifications()
            ) {
              const notes = cur.hydrated.taskRuntime.drainPendingNotifications()
              if (notes.length > 0) {
                triggerAutoWakeupPrompt?.(cur, formatTaskNotificationsBlock(notes))
              }
            }
          }
        }),
        engineScope
      ).pipe(withoutParentSpan)

      const runner = Context.get(engineCtx, SessionRunner)
      const bus = Context.get(engineCtx, SessionEventBus)
      const taskRuntime = Context.get(engineCtx, TaskRuntimeService)
      return { engineScope, engineCtx, runner, bus, taskRuntime }
    })

  const ensureHydrated = Effect.fn("PsionicServer.SessionHost.ensureHydrated")(function* (
    entry: ManagedEngineSession
  ): Effect.fn.Return<HydratedSessionRuntime, InvalidRequestError> {
    if (entry.hydrated !== undefined) {
      return entry.hydrated
    }
    return yield* entry.hydrationMutex.withPermits(1)(
      Effect.gen(function* () {
        if (entry.hydrated !== undefined) {
          return entry.hydrated
        }
        const built = yield* buildEngineRuntimeForSession(entry.id, () => entry)
        const hydrateReq: CreateSessionRequest = {
          ...entry.createRequest,
          sessionID: entry.id,
          resumeSessionID: entry.createRequest.resumeSessionID ?? entry.id,
          title: entry.title,
          cwd: entry.cwd,
          model: entry.model,
          provider: entry.provider,
          baseUrl: entry.baseUrl,
          permissionMode: entry.permissionMode,
          ...(entry.reasoningEffort !== undefined
            ? { reasoningEffort: entry.reasoningEffort }
            : {}),
          ...(entry.transcriptPath !== undefined ? { transcriptPath: entry.transcriptPath } : {}),
          driverKind: entry.driverKind,
          ...(entry.driverMeta !== undefined ? { driverMeta: entry.driverMeta } : {})
        }
        const targetDriver = resolveDriver(entry.driverKind)
        const instance = yield* targetDriver
          .createSession({
            sessionID: entry.id,
            cwd: entry.cwd,
            request: hydrateReq,
            respawnCount: entry.respawnCount,
            engineContext: built.engineCtx,
            isRehydration: true,
            transcriptPath: entry.transcriptPath,
            driverKind: entry.driverKind,
            driverMeta: entry.driverMeta
          })
          .pipe(
            Effect.onError(() => Scope.close(built.engineScope, Exit.void).pipe(Effect.ignore))
          )

        const runtime: HydratedSessionRuntime = {
          ...built,
          instance
        }
        entry.hydrated = runtime
        const prevTranscriptPath = entry.transcriptPath
        syncMetadataFromInstance(entry)
        if (entry.transcriptPath !== prevTranscriptPath) {
          yield* store.upsertSession(toPersistedRow(entry))
        }
        return runtime
      })
    )
  })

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
    const driverKind = request.driverKind?.trim() || "psionic"
    return yield* Effect.gen(function* () {
      let managedRef: ManagedEngineSession | undefined
      const built = yield* buildEngineRuntimeForSession(id, () => managedRef)
      const targetDriver = resolveDriver(driverKind)
      const instance = yield* targetDriver
        .createSession({
          sessionID: id,
          cwd,
          request,
          respawnCount: 0,
          engineContext: built.engineCtx,
          transcriptPath: request.transcriptPath,
          driverKind,
          driverMeta: request.driverMeta
        })
        .pipe(Effect.onError(() => Scope.close(built.engineScope, Exit.void).pipe(Effect.ignore)))

      if (shuttingDown) {
        if (instance.dispose) {
          yield* instance.dispose().pipe(Effect.ignore)
        }
        yield* Scope.close(built.engineScope, Exit.void).pipe(Effect.ignore)
        return yield* new ServerShuttingDownError({
          message: "Server is shutting down and cannot create new sessions"
        })
      }

      const nowIso = new Date(nowMs).toISOString()
      const runtime: HydratedSessionRuntime = {
        ...built,
        instance
      }
      const initialEffort = instance.getReasoningEffort?.() ?? request.reasoningEffort
      const initialTranscriptPath = instance.getTranscriptPath?.() ?? request.transcriptPath
      const initialDriverMeta = instance.getDriverMeta?.() ?? request.driverMeta

      const rawInitialTitle = instance.getTitle?.() ?? request.title?.trim()
      const initialTitle =
        rawInitialTitle && !isPlaceholderSessionTitle(rawInitialTitle)
          ? rawInitialTitle
          : DEFAULT_SESSION_TITLE

      const entry: ManagedEngineSession = {
        id,
        cwd,
        createdAt: nowIso,
        updatedAt: nowIso,
        createRequest: request,
        maxEventBufferSize: Math.max(16, request.maxEventBufferSize ?? defaultBufferSize),
        userStoppedTaskIds: new Set(),
        hydrationMutex: Semaphore.makeUnsafe(1),
        promptMutex: Semaphore.makeUnsafe(1),
        logMutex: Semaphore.makeUnsafe(1),
        hydrated: runtime,
        title: initialTitle,
        model: instance.getModel(),
        provider: instance.getProvider(),
        baseUrl: instance.getBaseUrl(),
        permissionMode: instance.getPermissionMode(),
        ...(initialEffort !== undefined ? { reasoningEffort: initialEffort } : {}),
        ...(initialTranscriptPath !== undefined ? { transcriptPath: initialTranscriptPath } : {}),
        driverKind: instance.getDriverKind?.() ?? driverKind,
        ...(initialDriverMeta !== undefined ? { driverMeta: initialDriverMeta } : {}),
        status: "idle",
        turns: 0,
        respawnCount: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        nextSeq: 1,
        logBuffer: [],
        logSubscribers: new Set(),
        pendingApprovals: new Map(),
        settledApprovals: new Map(),
        commandReceipts: new Map()
      }
      managedRef = entry
      sessions.set(id, entry)
      yield* appendLog(entry, "session_created", {}, nowMs)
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

    const clientMessageId = extractClientMessageId(request)
    const enforceDedup = clientMessageId !== undefined

    const executeTurn = (
      runtime: HydratedSessionRuntime,
      promptText: string,
      currentTurn: number
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const { slot, release } = yield* runtime.runner.acquireTurnSlot(entry.id)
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
            yield* Effect.uninterruptible(
              entry.logMutex.withPermits(1)(
                Effect.gen(function* () {
                  entry.pendingApprovals.set(approvalID, pendingSlot)
                  entry.status = "waiting_approval"
                  const approvalLogItem = buildLogEntryInMemory(
                    entry,
                    "approval_required",
                    {
                      turnNumber: currentTurn,
                      approvalID,
                      approval: snapshot
                    },
                    reqNowMs
                  )
                  yield* store.recordPendingApproval({
                    session: toPersistedRow(entry),
                    approval: snapshot,
                    event: approvalLogItem,
                    maxEventBufferSize: entry.maxEventBufferSize
                  })
                  broadcastLogEntry(entry, approvalLogItem, reqNowMs)
                })
              )
            )

            const onSignalAbort = (): void => {
              if (!pendingSlot.settled) {
                pendingSlot.settled = true
                entry.pendingApprovals.delete(approvalID)
                if (entry.status === "waiting_approval" && entry.pendingApprovals.size === 0) {
                  entry.status = "running"
                }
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
            if (slot.abortController.signal.aborted || approvalReq.signal?.aborted) {
              onSignalAbort()
            } else {
              slot.abortController.signal.addEventListener("abort", onSignalAbort, { once: true })
              approvalReq.signal?.addEventListener("abort", onSignalAbort, { once: true })
            }
            const settled = yield* Deferred.await(deferred).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  slot.abortController.signal.removeEventListener("abort", onSignalAbort)
                  approvalReq.signal?.removeEventListener("abort", onSignalAbort)
                })
              )
            )
            if (settled.source === "abort" && !(shuttingDown && options.simulateSigkillOnShutdown?.() === true)) {
              yield* store.settleApproval({
                session: toPersistedRow(entry),
                approvalId: approvalID,
                status: "aborted",
                settlement: settled,
                maxEventBufferSize: entry.maxEventBufferSize
              })
            }
            return settled
          })

        const exit = yield* runtime.instance
          .runTurn({
            sessionID: entry.id,
            turnNumber: currentTurn,
            prompt: promptText,
            signal: slot.abortController.signal,
            images: request.images,
            metadata: request.metadata,
            emitTurnEvent: (ev) =>
              Effect.gen(function* () {
                const ts = yield* Clock.currentTimeMillis
                const normalizedEv =
                  typeof ev === "object" && ev !== null && !Array.isArray(ev)
                    ? (ev as Readonly<Record<string, unknown>>)
                    : { value: ev }
                yield* appendLog(
                  entry,
                  "turn_event",
                  { turnNumber: currentTurn, event: normalizedEv },
                  ts
                )
                yield* runtime.bus.publish({
                  sessionId: entry.id,
                  kind: "turn.event",
                  turnId: `turn_${currentTurn}`,
                  payload: ev
                })
              }),
            requestApproval
          })
          .pipe(Effect.ensuring(release), Effect.exit)

        const endMs = yield* Clock.currentTimeMillis
        if (shuttingDown && options.simulateSigkillOnShutdown?.() === true) {
          return
        }
        syncMetadataFromInstance(entry)
        if (slot.abortController.signal.aborted || Exit.hasInterrupts(exit)) {
          const nextAbortStatus: SessionStatus =
            slot.getInterruptionReason() === "teardown" || shuttingDown
              ? "idle"
              : entry.status !== "stopped"
                ? "stopped"
                : entry.status
          yield* appendLog(
            entry,
            "turn_aborted",
            { turnNumber: currentTurn },
            endMs,
            { status: nextAbortStatus }
          )
          yield* runtime.bus.publish({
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
          yield* appendLog(
            entry,
            "turn_error",
            { turnNumber: currentTurn, error: msg },
            endMs,
            { status: "error", lastError: msg }
          )
          yield* runtime.bus.publish({
            sessionId: entry.id,
            kind: "turn.failed",
            turnId: `turn_${currentTurn}`,
            payload: { turnNumber: currentTurn, error: msg }
          })
          return
        }

        yield* appendLog(
          entry,
          "turn_complete",
          { turnNumber: currentTurn },
          endMs,
          {
            status: "idle",
            inputTokensDelta: exit.value.usage?.inputTokens,
            outputTokensDelta: exit.value.usage?.outputTokens
          }
        )
        yield* runtime.bus.publish({
          sessionId: entry.id,
          kind: "turn.completed",
          turnId: `turn_${currentTurn}`,
          payload: { turnNumber: currentTurn, usage: exit.value.usage }
        })

        // Drain any steered prompts queued while this turn ran
        const queued = yield* runtime.runner.drainQueuedPrompts(entry.id)
        if (queued.length > 0 && !shuttingDown) {
          const combined = queued.map((q) => q.prompt).join("\n")
          const nextTurn = entry.turns + 1
          entry.activeTurnNumber = nextTurn
          const steerMs = yield* Clock.currentTimeMillis
          yield* appendLog(
            entry,
            "turn_start",
            { turnNumber: nextTurn, prompt: combined },
            steerMs,
            { status: "running", turns: nextTurn }
          )
          yield* executeTurn(runtime, combined, nextTurn)
          return
        }

        // Drain any `<task-notification>` that arrived right as the turn transitioned to idle
        if (
          options.autoWakeupOnTaskCompletion !== false &&
          !shuttingDown &&
          runtime.taskRuntime.hasPendingNotifications()
        ) {
          const notes = runtime.taskRuntime.drainPendingNotifications()
          if (notes.length > 0) {
            const wakeupPrompt = formatTaskNotificationsBlock(notes)
            const nextTurn = entry.turns + 1
            entry.activeTurnNumber = nextTurn
            const wakeMs = yield* Clock.currentTimeMillis
            yield* appendLog(
              entry,
              "turn_start",
              { turnNumber: nextTurn, prompt: wakeupPrompt },
              wakeMs,
              { status: "running", turns: nextTurn }
            )
            yield* runtime.bus.publish({
              sessionId: entry.id,
              kind: "turn.started",
              turnId: `turn_${nextTurn}`,
              payload: { turnNumber: nextTurn, prompt: wakeupPrompt }
            })
            yield* executeTurn(runtime, wakeupPrompt, nextTurn)
          }
        }
      })

    type PromptAdmissionResult =
      | {
          readonly kind: "deduped"
          readonly receipt: DaemonCommandReceiptRecord
          readonly waitDone?: Deferred.Deferred<void> | undefined
        }
      | {
          readonly kind: "steered"
          readonly turnNumber: number
          readonly startSeq: number
          readonly status: SessionStatus
        }
      | {
          readonly kind: "started"
          readonly turnNumber: number
          readonly startSeq: number
          readonly turnDone: Deferred.Deferred<void>
        }

    const admission: PromptAdmissionResult = yield* entry.promptMutex.withPermits(1)(
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (shuttingDown) {
            return yield* new ServerShuttingDownError({
              message: "Server is shutting down and cannot accept new prompts"
            })
          }
          if (enforceDedup && clientMessageId !== undefined) {
            const cachedReceipt = entry.commandReceipts.get(clientMessageId)
            if (cachedReceipt !== undefined) {
              return {
                kind: "deduped" as const,
                receipt: cachedReceipt,
                waitDone:
                  request.wait === true && entry.activeTurnNumber === cachedReceipt.turnNumber
                    ? entry.activeTurnDone
                    : undefined
              }
            }
            const persistedOpt = yield* store.getCommandReceipt(entry.id, clientMessageId)
            if (Option.isSome(persistedOpt)) {
              entry.commandReceipts.set(clientMessageId, persistedOpt.value)
              return {
                kind: "deduped" as const,
                receipt: persistedOpt.value,
                waitDone:
                  request.wait === true && entry.activeTurnNumber === persistedOpt.value.turnNumber
                    ? entry.activeTurnDone
                    : undefined
              }
            }
          }

          const runtime = yield* restore(ensureHydrated(entry))
          if (shuttingDown) {
            return yield* new ServerShuttingDownError({
              message: "Server is shutting down and cannot accept new prompts"
            })
          }

          if (
            request.delivery === "steer" &&
            (entry.status === "running" || entry.status === "waiting_approval")
          ) {
            const steeredSubagents = runtime.instance.steerActiveSubagents?.(request.prompt) ?? 0
            if (steeredSubagents === 0) {
              yield* runtime.runner.enqueuePrompt(sessionID, request.prompt, request.metadata)
            }
            const startSeq = Math.max(0, entry.nextSeq - 1)
            if (enforceDedup && clientMessageId !== undefined) {
              const steerNowMs = yield* Clock.currentTimeMillis
              const saved = yield* store.recordCommandReceipt({
                sessionId: entry.id,
                clientMessageId,
                turnNumber: entry.turns,
                startSeq,
                acceptedAt: new Date(steerNowMs).toISOString()
              })
              entry.commandReceipts.set(clientMessageId, saved)
            }
            return {
              kind: "steered" as const,
              turnNumber: entry.turns,
              startSeq,
              status: entry.status
            }
          }

          // If the previous turn is already unwinding from a user Stop/abort, wait briefly for
          // its finalizer to release the runner slot instead of racing with a spurious 409 busy error.
          const settlingTurnDone =
            entry.abortingTurnDone !== undefined && entry.activeTurnDone === entry.abortingTurnDone
              ? entry.abortingTurnDone
              : entry.status !== "running" &&
                  entry.status !== "waiting_approval" &&
                  entry.activeTurnDone !== undefined
                ? entry.activeTurnDone
                : undefined
          if (settlingTurnDone !== undefined) {
            yield* restore(
              Deferred.await(settlingTurnDone).pipe(
                Effect.timeoutOption(Duration.seconds(10)),
                Effect.ignore
              )
            )
            if (shuttingDown) {
              return yield* new ServerShuttingDownError({
                message: "Server is shutting down and cannot accept new prompts"
              })
            }
          }

          if (
            entry.status === "running" ||
            entry.status === "waiting_approval" ||
            runtime.runner.isActiveSync(sessionID)
          ) {
            return yield* new SessionBusyError({
              sessionID,
              message: `Session '${sessionID}' already has an active turn in progress`
            })
          }

          const nowMs = yield* Clock.currentTimeMillis
          const acceptedAt = new Date(nowMs).toISOString()
          const dbOutcome = yield* entry.logMutex.withPermits(1)(
            Effect.gen(function* () {
              if (shuttingDown) {
                return yield* new ServerShuttingDownError({
                  message: "Server is shutting down and cannot accept new prompts"
                })
              }
              const candidateTurn = entry.turns + 1
              const candidateSeq = entry.nextSeq
              const startEvent: SessionLogEntry = {
                seq: candidateSeq,
                sessionID: entry.id,
                timestamp: acceptedAt,
                type: "turn_start",
                turnNumber: candidateTurn,
                prompt: request.prompt
              }
              const candidateRow: PersistedDaemonSessionRow = {
                ...toPersistedRow(entry),
                status: "running",
                turns: candidateTurn,
                latestSeq: candidateSeq,
                lastError: undefined,
                updatedAt: acceptedAt
              }

              const dbAdmission = yield* store.admitPromptTurn({
                session: candidateRow,
                clientMessageId: enforceDedup ? clientMessageId : undefined,
                startEvent,
                acceptedAt,
                maxEventBufferSize: entry.maxEventBufferSize
              })

              if (!dbAdmission.admitted) {
                return {
                  admitted: false as const,
                  existing: dbAdmission.existing
                }
              }

              entry.turns = candidateTurn
              entry.nextSeq = candidateSeq + 1
              entry.status = "running"
              entry.lastError = undefined
              entry.updatedAt = acceptedAt
              if (enforceDedup && clientMessageId !== undefined) {
                entry.commandReceipts.set(clientMessageId, {
                  sessionId: entry.id,
                  clientMessageId,
                  turnNumber: candidateTurn,
                  startSeq: candidateSeq,
                  acceptedAt
                })
              }
              broadcastLogEntry(entry, startEvent, nowMs)
              return {
                admitted: true as const,
                candidateTurn,
                candidateSeq
              }
            })
          )

          if (!dbOutcome.admitted) {
            if (clientMessageId !== undefined) {
              entry.commandReceipts.set(clientMessageId, dbOutcome.existing)
            }
            return {
              kind: "deduped" as const,
              receipt: dbOutcome.existing,
              waitDone:
                request.wait === true && entry.activeTurnNumber === dbOutcome.existing.turnNumber
                  ? entry.activeTurnDone
                  : undefined
            }
          }

          const { candidateTurn, candidateSeq } = dbOutcome
          const turnDone = Deferred.makeUnsafe<void>()
          entry.activeTurnDone = turnDone
          entry.activeTurnNumber = candidateTurn

          yield* runtime.bus.publish({
            sessionId: entry.id,
            kind: "turn.started",
            turnId: `turn_${candidateTurn}`,
            payload: { turnNumber: candidateTurn, prompt: request.prompt }
          })

          if (candidateTurn === 1 && request.metadata?.["autoWakeup"] !== true) {
            yield* scheduleAutoTitleForPrompt(entry, request.prompt)
          }

          yield* runtime.runner.forkBackground(
            `session.turn.${entry.id}.${candidateTurn}`,
            executeTurn(runtime, request.prompt, candidateTurn).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (entry.activeTurnDone === turnDone) {
                    entry.activeTurnDone = undefined
                    entry.activeTurnNumber = undefined
                  }
                  if (entry.abortingTurnDone === turnDone) {
                    entry.abortingTurnDone = undefined
                  }
                  Deferred.doneUnsafe(turnDone, Exit.void)
                })
              )
            )
          )

          return {
            kind: "started" as const,
            turnNumber: candidateTurn,
            startSeq: candidateSeq,
            turnDone
          }
        })
      )
    )

    if (admission.kind === "deduped") {
      if (admission.waitDone !== undefined) {
        yield* Deferred.await(admission.waitDone)
      }
      return {
        accepted: true as const,
        sessionID: entry.id,
        turnNumber: admission.receipt.turnNumber,
        startSeq: admission.receipt.startSeq,
        status: entry.status
      }
    }

    if (admission.kind === "steered") {
      return {
        accepted: true as const,
        sessionID: entry.id,
        turnNumber: admission.turnNumber,
        startSeq: admission.startSeq,
        status: admission.status,
        queued: true
      }
    }

    if (request.wait === true) {
      yield* Deferred.await(admission.turnDone)
    }

    return {
      accepted: true as const,
      sessionID: entry.id,
      turnNumber: admission.turnNumber,
      startSeq: admission.startSeq,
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

    const settlement: ApprovalSettlementResult = {
      approvalID,
      decision: request.decision,
      source: request.source ?? "psionic-client",
      ...(request.feedback !== undefined ? { feedback: request.feedback } : {}),
      ...(request.answers !== undefined ? { answers: request.answers } : {}),
      settledAt
    }

    yield* Effect.uninterruptible(
      entry.logMutex.withPermits(1)(
        Effect.gen(function* () {
          if (options.plantBug !== "allow-double-approval") {
            pending.settled = true
            entry.pendingApprovals.delete(approvalID)
          }
          entry.settledApprovals.set(approvalID, settlement)
          if (entry.pendingApprovals.size === 0 && entry.status === "waiting_approval") {
            entry.status = "running"
          }
          const resolvedLog = buildLogEntryInMemory(
            entry,
            "approval_resolved",
            {
              approvalID,
              decision: request.decision,
              decisionSource: settlement.source
            },
            nowMs
          )
          yield* store.settleApproval({
            session: toPersistedRow(entry),
            approvalId: approvalID,
            status: "settled",
            settlement,
            event: resolvedLog,
            maxEventBufferSize: entry.maxEventBufferSize
          })
          broadcastLogEntry(entry, resolvedLog, nowMs)
        })
      )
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
    if (!entry.hydrated) {
      return {
        sessionID: entry.id,
        promoted: [],
        session: toSummary(entry)
      }
    }
    const runtime = entry.hydrated
    const promoted: ReadonlyArray<PromotedTaskSummary> = runtime.instance.promoteForegroundTasks
      ? yield* runtime.instance.promoteForegroundTasks()
      : yield* runtime.taskRuntime.promoteAllForegroundTasksEffect()
    const nowMs = yield* Clock.currentTimeMillis
    entry.updatedAt = new Date(nowMs).toISOString()
    yield* store.upsertSession(toPersistedRow(entry))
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
    if (!entry.hydrated) {
      return {
        sessionID: entry.id,
        hasForegroundTask: false,
        runningBackgroundBashCount: 0,
        tasks: []
      }
    }
    const runtime = entry.hydrated
    if (runtime.instance.listTasks) {
      const custom = yield* runtime.instance.listTasks(query)
      return {
        sessionID: entry.id,
        ...custom
      }
    }
    const tasks = runtime.taskRuntime.listTasks().map(toSessionTaskSummary)
    let outputDelta: SessionTaskOutputDeltaInfo | undefined
    const targetTaskId = query?.taskID?.trim()
    if (targetTaskId && targetTaskId.length > 0) {
      const delta = runtime.taskRuntime.readTaskOutputDelta(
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
        runtime.instance.getHasForegroundTask?.() ?? runtime.taskRuntime.hasForegroundTask(),
      runningBackgroundBashCount:
        runtime.instance.getRunningBackgroundBashCount?.() ??
        runtime.taskRuntime.getRunningBackgroundBashCount(),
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
    if (!entry.hydrated) {
      return {
        ok: false,
        sessionID: entry.id,
        taskID: cleanTaskId,
        error: `Task '${cleanTaskId}' not found`,
        session: toSummary(entry)
      }
    }
    const runtime = entry.hydrated
    entry.userStoppedTaskIds.add(cleanTaskId)
    if (runtime.instance.stopTask) {
      const custom = yield* runtime.instance.stopTask(cleanTaskId)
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
    const stopped = yield* runtime.taskRuntime.stopTask(cleanTaskId)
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
      const trimmedCmd = request.command.trim().replace(/^\/+/, "")
      const cmdName = (trimmedCmd.split(/\s+/)[0] ?? "").toLowerCase()
      if (cmdName.length === 0) {
        return yield* new InvalidRequestError({
          field: "command",
          message: "Command name must not be empty"
        })
      }
      return yield* entry.promptMutex.withPermits(1)(
        Effect.gen(function* () {
          if (
            (cmdName === "clear" || cmdName === "compact" || cmdName === "rewind") &&
            (entry.status === "running" || entry.status === "waiting_approval")
          ) {
            return yield* new SessionBusyError({
              sessionID,
              message: `Cannot run '/${cmdName}' while session '${sessionID}' has an active turn`
            })
          }
          const runtime = yield* ensureHydrated(entry)
          if (runtime.instance.executeCommand) {
            const res = yield* runtime.instance.executeCommand(request)
            if (res.kind === "clear") {
              entry.turns = 0
              yield* runtime.taskRuntime.retireTasksAfterTurnEffect(0)
            } else if (res.kind === "rewind" && res.ok) {
              const rawRewound = res.data?.["rewoundTurns"]
              const rewoundTurns =
                typeof rawRewound === "number" && Number.isFinite(rawRewound)
                  ? Math.max(0, Math.trunc(rawRewound))
                  : 1
              if (rewoundTurns > 0) {
                entry.turns = Math.max(0, entry.turns - rewoundTurns)
                yield* runtime.taskRuntime.retireTasksAfterTurnEffect(entry.turns)
              }
            }
            const nowMs = yield* Clock.currentTimeMillis
            entry.updatedAt = new Date(nowMs).toISOString()
            yield* store.upsertSession(toPersistedRow(entry))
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
              output: runtime.taskRuntime.formatTaskList(),
              session: toSummary(entry)
            }
          }
          return yield* new InvalidRequestError({
            field: "command",
            message: `Command '${request.command}' is not supported by this session`
          })
        })
      )
    }
  )

  const getSessionSnapshot = Effect.fn("PsionicServer.SessionHost.getSessionSnapshot")(function* (
    sessionID: string
  ) {
    const entry = yield* requireSession(sessionID)
    const runtime = yield* ensureHydrated(entry).pipe(Effect.option)
    const summary = toSummary(entry)
    if (Option.isSome(runtime) && runtime.value.instance.getStateSnapshot) {
      const snap = yield* runtime.value.instance.getStateSnapshot()
      return {
        session: summary,
        ...snap
      }
    }
    return {
      session: summary,
      history: [],
      turnSnapshots: [],
      slashCommands: [],
      ...(entry.transcriptPath !== undefined ? { transcriptPath: entry.transcriptPath } : {})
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
    yield* store.abortPendingApprovals(entry.id, new Date(nowMs).toISOString())
    const inFlightTurnDone = entry.activeTurnDone
    if (inFlightTurnDone !== undefined) {
      entry.abortingTurnDone = inFlightTurnDone
    }
    const interrupted = entry.hydrated
      ? yield* entry.hydrated.runner.interrupt(entry.id, reason)
      : false
    if (request?.stopSession !== false) {
      entry.status = "stopped"
    } else if (interrupted) {
      entry.status = "idle"
    }
    if (inFlightTurnDone !== undefined) {
      yield* Deferred.await(inFlightTurnDone).pipe(
        Effect.timeoutOption(Duration.seconds(10)),
        Effect.ignore
      )
      if (entry.abortingTurnDone === inFlightTurnDone && entry.activeTurnDone !== inFlightTurnDone) {
        entry.abortingTurnDone = undefined
      }
    }
    if (request?.stopSession === false && entry.status === "stopped") {
      entry.status = "idle"
    }
    if (request?.stopSession !== false) {
      yield* appendLog(entry, "session_stopped", {}, yield* Clock.currentTimeMillis)
    } else {
      entry.updatedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      yield* store.upsertSession(toPersistedRow(entry))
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
    const runtime = yield* ensureHydrated(entry).pipe(Effect.orDie)
    const nowMsBefore = yield* Clock.currentTimeMillis
    denyAllPendingApprovals(entry, nowMsBefore)
    yield* store.abortPendingApprovals(entry.id, new Date(nowMsBefore).toISOString())
    yield* runtime.runner.interrupt(entry.id, "respawn").pipe(Effect.ignore)
    if (runtime.instance.dispose) {
      yield* runtime.instance.dispose().pipe(Effect.ignore)
    }
    const nextRespawn = entry.respawnCount + 1
    const targetDriver = resolveDriver(entry.driverKind)
    const freshInstance = yield* targetDriver
      .createSession({
        sessionID: entry.id,
        cwd: entry.cwd,
        request: entry.createRequest,
        respawnCount: nextRespawn,
        engineContext: runtime.engineCtx,
        transcriptPath: entry.transcriptPath,
        driverKind: entry.driverKind,
        driverMeta: entry.driverMeta
      })
      .pipe(Effect.orDie)
    runtime.instance = freshInstance
    entry.respawnCount = nextRespawn
    entry.status = "idle"
    entry.lastError = undefined
    const nowMs = yield* Clock.currentTimeMillis
    yield* appendLog(entry, "session_respawned", { respawnCount: nextRespawn }, nowMs)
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
    return yield* entry.promptMutex.withPermits(1)(
      Effect.gen(function* () {
        if (entry.status === "running" || entry.status === "waiting_approval") {
          return yield* new SessionBusyError({
            sessionID,
            message: `Cannot rewind session '${sessionID}' while a turn is active`
          })
        }
        const runtime = yield* ensureHydrated(entry)
        if (!runtime.instance.rewind) {
          return {
            ok: false,
            sessionID,
            rewoundTurns: 0,
            message: "Rewind is not supported by this session backend",
            session: toSummary(entry)
          }
        }
        const res = yield* runtime.instance.rewind(request)
        if (res.ok && res.rewoundTurns > 0) {
          entry.turns = Math.max(0, entry.turns - res.rewoundTurns)
          yield* runtime.taskRuntime.retireTasksAfterTurnEffect(entry.turns)
          const nowMs = yield* Clock.currentTimeMillis
          yield* appendLog(entry, "session_rewound", { rewoundTurns: res.rewoundTurns }, nowMs)
          const summary = toSummary(entry)
          yield* feed.publish({
            type: "session.updated",
            directory: entry.cwd,
            sessionID: entry.id,
            data: summary as unknown as Record<string, unknown>
          })
        }
        return {
          ok: res.ok,
          sessionID,
          rewoundTurns: res.rewoundTurns,
          message: res.message,
          ...(res.restoredFiles !== undefined ? { restoredFiles: res.restoredFiles } : {}),
          ...(res.removedFiles !== undefined ? { removedFiles: res.removedFiles } : {}),
          session: toSummary(entry)
        }
      })
    )
  })

  const configureSession = Effect.fn("PsionicServer.SessionHost.configureSession")(function* (
    sessionID: string,
    request: ConfigureSessionRequest
  ) {
    const entry = yield* requireSession(sessionID)
    const runtime = yield* ensureHydrated(entry)
    let switchedDriver = false
    if (request.agentId !== undefined) {
      const rawAgentId = request.agentId.trim().toLowerCase()
      if (!rawAgentId) {
        return yield* new InvalidRequestError({ field: "agentId", message: "Empty agentId" })
      }
      const targetHarness: "psionic-code" | ExternalHarnessName | undefined =
        rawAgentId === "psionic-code" || rawAgentId === "psionic"
          ? "psionic-code"
          : rawAgentId === "claude"
            ? "claude-code"
            : rawAgentId === "antigravity" ||
                rawAgentId === "claude-code" ||
                rawAgentId === "codex" ||
                rawAgentId === "gemini-cli" ||
                rawAgentId === "opencode" ||
                rawAgentId === "hermes"
              ? rawAgentId
              : undefined
      if (!targetHarness) {
        return yield* new InvalidRequestError({
          field: "agentId",
          message: `Unsupported harness '${request.agentId}'`
        })
      }
      const currentHarness =
        (typeof entry.driverMeta?.["sourceHarness"] === "string"
          ? entry.driverMeta["sourceHarness"].trim().toLowerCase()
          : undefined) ??
        (typeof entry.createRequest.agentId === "string"
          ? entry.createRequest.agentId.trim().toLowerCase()
          : undefined) ??
        (entry.driverKind === "psionic" ? "psionic-code" : entry.driverKind)
      if (targetHarness !== currentHarness) {
        if (entry.status === "running" || entry.status === "waiting_approval") {
          return yield* new InvalidRequestError({
            field: "agentId",
            message: "Cannot switch harness while a turn is running"
          })
        }
        const rawReqModel = request.model !== undefined ? request.model.trim() : undefined
        if (request.model !== undefined && !rawReqModel) {
          return yield* new InvalidRequestError({ field: "model", message: "Empty model" })
        }
        let nextDriverKind: string
        let nextDriverMeta: Readonly<Record<string, unknown>> | undefined
        let nextModel: string | undefined
        if (targetHarness === "psionic-code") {
          nextDriverKind = "psionic"
          nextDriverMeta = undefined
          const isLocalCandidate = (m: string | undefined): boolean =>
            Boolean(m && (m.startsWith("psionic/") || m.startsWith("local/")))
          nextModel =
            rawReqModel ??
            (isLocalCandidate(entry.model) ? entry.model : "psionic/zeratul")
        } else {
          const spec = resolveCatalogNativeDriverSpec(targetHarness, {
            commandOverrides: options.driverCommandOverrides as
              | Readonly<
                  Partial<
                    Record<
                      ExternalHarnessName,
                      {
                        readonly command: string
                        readonly args?: ReadonlyArray<string> | undefined
                      }
                    >
                  >
                >
              | undefined
          })
          if (!spec || !spec.binaryInstalled) {
            return yield* new InvalidRequestError({
              field: "agentId",
              message: `Harness '${targetHarness}' is not installed on this host`
            })
          }
          nextDriverKind = spec.driverKind
          nextDriverMeta = {
            sourceHarness: targetHarness,
            command: spec.command,
            ...(spec.args ? { args: [...spec.args] } : {})
          }
          const isPsionicOnlyModel =
            rawReqModel !== undefined &&
            (rawReqModel === "psionic/zeratul" ||
              rawReqModel === "local/pq4a" ||
              rawReqModel.startsWith("psionic/") ||
              rawReqModel.startsWith("local/"))
          nextModel = isPsionicOnlyModel ? undefined : rawReqModel
        }
        const nextCreateRequest: CreateSessionRequest = {
          ...entry.createRequest,
          agentId: targetHarness,
          driverKind: nextDriverKind,
          ...(nextDriverMeta !== undefined
            ? { driverMeta: nextDriverMeta }
            : { driverMeta: undefined }),
          model: nextModel,
          ...(request.provider !== undefined
            ? { provider: request.provider.trim() || undefined }
            : { provider: undefined }),
          ...(request.baseUrl !== undefined
            ? { baseUrl: request.baseUrl.trim() || undefined }
            : { baseUrl: undefined }),
          ...(request.protocol !== undefined
            ? { protocol: request.protocol.trim() || undefined }
            : {}),
          ...(request.executionStrategy !== undefined
            ? { executionStrategy: request.executionStrategy }
            : {}),
          ...(request.contextLimit !== undefined
            ? { contextLimit: request.contextLimit }
            : {})
        }
        const targetDriver = resolveDriver(nextDriverKind)
        const freshInstance = yield* targetDriver.createSession({
          sessionID: entry.id,
          cwd: entry.cwd,
          request: nextCreateRequest,
          respawnCount: entry.respawnCount,
          engineContext: runtime.engineCtx,
          transcriptPath: entry.transcriptPath,
          driverKind: nextDriverKind,
          driverMeta: nextDriverMeta
        })
        if (runtime.instance.dispose) {
          yield* runtime.instance.dispose().pipe(Effect.ignore)
        }
        runtime.instance = freshInstance
        entry.driverKind = nextDriverKind
        entry.driverMeta = nextDriverMeta
        entry.createRequest = nextCreateRequest
        entry.status = "idle"
        entry.lastError = undefined
        syncMetadataFromInstance(entry)
        switchedDriver = true
      }
    }
    const hasEndpointField =
      !switchedDriver &&
      (request.model !== undefined ||
        request.provider !== undefined ||
        request.baseUrl !== undefined ||
        request.protocol !== undefined ||
        request.executionStrategy !== undefined ||
        request.contextLimit !== undefined)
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
      const strat = request.executionStrategy
      if (runtime.instance.setEndpoint) {
        runtime.instance.setEndpoint({
          ...(m !== undefined ? { model: m } : {}),
          ...(p ? { provider: p } : {}),
          ...(b !== undefined ? { baseUrl: b } : {}),
          ...(proto ? { protocol: proto } : {}),
          ...(strat !== undefined ? { executionStrategy: strat } : {}),
          ...(request.contextLimit !== undefined ? { contextLimit: request.contextLimit } : {})
        })
      } else if (m !== undefined) {
        runtime.instance.setModel?.(m)
      }
      entry.createRequest = {
        ...entry.createRequest,
        ...(m !== undefined ? { model: m } : {}),
        ...(p ? { provider: p } : {}),
        ...(b !== undefined ? { baseUrl: b } : {}),
        ...(proto ? { protocol: proto } : {}),
        ...(strat !== undefined ? { executionStrategy: strat } : {}),
        ...(request.contextLimit !== undefined ? { contextLimit: request.contextLimit } : {})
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
      runtime.instance.setPermissionMode?.(pm)
      entry.permissionMode = pm
      entry.createRequest = { ...entry.createRequest, permissionMode: pm }
    }
    if (request.reasoningEffort !== undefined) {
      const trimmedEffort = request.reasoningEffort.trim()
      runtime.instance.setReasoningEffort?.(trimmedEffort)
      entry.reasoningEffort = trimmedEffort
      entry.createRequest = { ...entry.createRequest, reasoningEffort: trimmedEffort }
    }
    if (request.title !== undefined) {
      runtime.instance.setTitle?.(request.title)
      entry.title = request.title
      entry.createRequest = { ...entry.createRequest, title: request.title }
      entry.autoTitleScheduled = true
    }
    const nowMs = yield* Clock.currentTimeMillis
    entry.updatedAt = new Date(nowMs).toISOString()
    yield* store.upsertSession(toPersistedRow(entry))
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
    sessionSummaryMetadata.delete(sessionID)
    denyAllPendingApprovals(entry)
    if (entry.hydrated) {
      yield* entry.hydrated.runner.interrupt(entry.id, "teardown").pipe(Effect.ignore)
    }
    for (const q of [...entry.logSubscribers]) {
      entry.logSubscribers.delete(q)
      yield* Queue.end(q).pipe(Effect.ignore)
    }
    if (entry.hydrated) {
      if (entry.hydrated.instance.dispose) {
        yield* entry.hydrated.instance.dispose().pipe(Effect.ignore)
      }
      yield* Scope.close(entry.hydrated.engineScope, Exit.void).pipe(Effect.ignore)
    }
    yield* store.removeSession(sessionID)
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
    const shutdownNowMs = yield* Clock.currentTimeMillis
    const shutdownIso = new Date(shutdownNowMs).toISOString()
    const allEntries = [...sessions.values()]
    const entriesWithPendingApprovals = new Set<string>()
    for (const entry of allEntries) {
      if (entry.pendingApprovals.size > 0) {
        entriesWithPendingApprovals.add(entry.id)
      }
      denyAllPendingApprovals(entry, shutdownNowMs)
    }
    yield* feed
      .publish({
        type: "server.shutting_down",
        data: { serverId, deadlineMs }
      })
      .pipe(Effect.ignore)

    yield* Effect.forEach(
      allEntries,
      (entry) =>
        Effect.gen(function* () {
          if (
            entriesWithPendingApprovals.has(entry.id) &&
            options.simulateSigkillOnShutdown?.() !== true
          ) {
            yield* store.abortPendingApprovals(entry.id, shutdownIso)
          }
          if (entry.hydrated) {
            yield* entry.hydrated.runner.interrupt(entry.id, "teardown").pipe(Effect.ignore)
            yield* entry.hydrated.runner.awaitIdle(entry.id).pipe(Effect.ignore)
            if (entry.hydrated.instance.dispose) {
              yield* entry.hydrated.instance.dispose().pipe(Effect.ignore)
            }
            yield* Scope.close(entry.hydrated.engineScope, Exit.void).pipe(Effect.ignore)
          }
          yield* entry.logMutex.withPermits(1)(Effect.void).pipe(Effect.ignore)
          for (const q of [...entry.logSubscribers]) {
            entry.logSubscribers.delete(q)
            yield* Queue.end(q).pipe(Effect.ignore)
          }
        }),
      { concurrency: "unbounded", discard: true }
    ).pipe(
      Effect.timeoutOption(Duration.millis(deadlineMs)),
      Effect.andThen(store.flushMaintenance().pipe(Effect.ignore)),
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
        if (!query?.includeCatalog || !defaultDriver.listPersistedSessions) {
          return active
        }
        const persisted = yield* defaultDriver.listPersistedSessions(dirFilter).pipe(
          Effect.orElseSucceed((): ReadonlyArray<SessionSummaryInfo> => [])
        )
        const activeIds = new Set(active.map((s) => s.id))
        return [...active, ...persisted.filter((p) => !activeIds.has(p.id))]
      }),
    createSession,
    getSession: (sessionID) => requireSession(sessionID).pipe(Effect.map(toSummary)),
    getRawSession: (sessionID) => sessions.get(sessionID)?.hydrated?.instance.raw,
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
