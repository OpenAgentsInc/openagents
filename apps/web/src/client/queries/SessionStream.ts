import { Query } from "effect/ui"
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import refs from "../../../confect/_generated/refs.ts"
import type { SessionSnapshotPayload } from "../../../confect/snapshots.spec.ts"
import { settleMessageActivity } from "@openagentsinc/shared/activity-fold.ts"
import {
  CC_EVENT_SCHEMA,
  foldCloudEventsToSnapshot,
  type CloudChatEvent
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  isTurnActivityStale,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL
} from "@openagentsinc/shared/turn-recovery.ts"
import { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { ConvexBrowserClient, readViteConvexUrl } from "../services/ConvexClientLayer.ts"
import { decodeResponseJson } from "../services/fetchSchemaJson.ts"
import { LocalCache } from "../services/LocalCache.ts"

const SessionSnapshotFromJson = Schema.fromJsonString(SessionSnapshot)

export const SessionStreamError = Schema.TaggedStruct("SessionStreamError", {
  message: Schema.String
})
export type SessionStreamError = typeof SessionStreamError.Type

const streamError = (message: string): SessionStreamError => ({
  _tag: "SessionStreamError",
  message
})

const STALE_STREAM_MS = 45_000
const VISIBLE_RESYNC_STALE_MS = 16_000
const CLEAN_RECONNECT_DELAY_MS = 300
const INITIAL_RETRY_DELAY_MS = 500
const MAX_RETRY_DELAY_MS = 5_000
const MAX_INITIAL_FAILURES = 6

const snapshotProgressed = (
  prev: SessionSnapshot | null,
  next: SessionSnapshot
): boolean => {
  if (prev === null) return true
  if (next.messages.length !== prev.messages.length) return true
  if (next.status !== prev.status) return true
  if (next.title !== prev.title) return true
  if ((next.projectId ?? null) !== (prev.projectId ?? null)) return true
  if ((next.teamId ?? null) !== (prev.teamId ?? null)) return true
  if (next.lastError !== prev.lastError) return true
  if ((next.phase ?? null) !== (prev.phase ?? null)) return true
  if ((next.phaseDetail ?? null) !== (prev.phaseDetail ?? null)) return true
  if ((next.pendingPermit?.ticket ?? null) !== (prev.pendingPermit?.ticket ?? null)) return true
  const prevQueue = prev.queuedTurns ?? []
  const nextQueue = next.queuedTurns ?? []
  if (nextQueue.length !== prevQueue.length) return true
  for (let i = 0; i < nextQueue.length; i += 1) {
    if (
      nextQueue[i]!.id !== prevQueue[i]!.id ||
      nextQueue[i]!.updatedAtMs !== prevQueue[i]!.updatedAtMs
    ) {
      return true
    }
  }
  const prevTail = prev.messages[prev.messages.length - 1]
  const nextTail = next.messages[next.messages.length - 1]
  if (prevTail && nextTail) {
    const prevAct = prevTail.activity
    const nextAct = nextTail.activity
    const prevActLast = prevAct && prevAct.length > 0 ? prevAct[prevAct.length - 1] : undefined
    const nextActLast = nextAct && nextAct.length > 0 ? nextAct[nextAct.length - 1] : undefined
    if (
      nextTail.text.length !== prevTail.text.length ||
      nextTail.thinking.length !== prevTail.thinking.length ||
      nextTail.tools.length !== prevTail.tools.length ||
      (nextTail.mcpElicitations?.length ?? 0) !== (prevTail.mcpElicitations?.length ?? 0) ||
      (nextTail.mcpApps?.length ?? 0) !== (prevTail.mcpApps?.length ?? 0) ||
      (nextAct?.length ?? 0) !== (prevAct?.length ?? 0) ||
      nextActLast?.running !== prevActLast?.running ||
      (nextActLast?.text?.length ?? 0) !== (prevActLast?.text?.length ?? 0) ||
      (nextActLast?.output?.length ?? 0) !== (prevActLast?.output?.length ?? 0) ||
      nextTail.streaming !== prevTail.streaming ||
      nextTail.ending !== prevTail.ending ||
      (nextTail.verification?.verifiedAt ?? null) !== (prevTail.verification?.verifiedAt ?? null) ||
      (nextTail.verification?.status ?? null) !== (prevTail.verification?.status ?? null)
    ) {
      return true
    }
  }
  return false
}

/**
 * Pure deterministic fold from Confect's reactive `snapshots:getSessionSnapshot` payload
 * (`conversation` + ordered `turnEvents` + live `streamDeltas` + `latestTurn`)
 * into a UI-ready `SessionSnapshot`.
 */
export const foldConvexSnapshotToSessionSnapshot = (
  sessionId: string,
  payload: SessionSnapshotPayload,
  opts?: {
    readonly defaultModel?: string | undefined
    readonly nowMs?: number | undefined
  }
): SessionSnapshot => {
  const conv = payload.conversation
  const latestTurn = payload.latestTurn
  const defaultModel = latestTurn?.model || opts?.defaultModel || "google/gemini-4-neon"

  const durableEvents: Array<CloudChatEvent> = payload.events.map((doc) => ({
    schema: CC_EVENT_SCHEMA,
    eventId: doc.sequence,
    conversation: doc.conversationId,
    turn: doc.turnId,
    sequence: doc.sequence,
    kind: doc.kind,
    text: doc.text,
    toolId: doc.toolId,
    toolName: doc.toolName,
    toolArgs: doc.toolArgs,
    diff: doc.diff,
    failed: doc.failed,
    approvalStatus: doc.approvalStatus,
    ...(doc.ticket !== undefined ? { ticket: doc.ticket } : {}),
    ...(doc.question !== undefined ? { question: doc.question } : {}),
    ...(doc.options !== undefined ? { options: [...doc.options] } : {}),
    compute: doc.compute,
    model: doc.model,
    costMsat: doc.costMsat,
    sourceDevice: doc.sourceDevice,
    workspace: doc.workspace,
    usage: doc.usage,
    stopReason: doc.stopReason,
    createdAtMs: doc.createdMs
  }))

  const baseSeq =
    durableEvents.length > 0
      ? durableEvents[durableEvents.length - 1]!.eventId
      : (conv?.lastEventSeq ?? 0)

  const deltaEvents: Array<CloudChatEvent> = payload.streamDeltas.map((delta, idx) => ({
    schema: CC_EVENT_SCHEMA,
    eventId: baseSeq + idx + 1,
    conversation: delta.conversationId,
    turn: delta.turnId,
    sequence: baseSeq + idx + 1,
    kind: delta.kind,
    text: delta.text,
    toolId: "",
    toolName: "",
    toolArgs: "",
    diff: "",
    failed: false,
    approvalStatus: "",
    compute: latestTurn?.compute ?? "sandbox",
    model: latestTurn?.model ?? defaultModel,
    costMsat: 0,
    sourceDevice: conv?.sourceDevice ?? "web",
    workspace: conv?.workspace ?? latestTurn?.workspace ?? "",
    usage: null,
    stopReason: "",
    createdAtMs: delta.createdMs
  }))

  const lastDurableEventMs =
    durableEvents.length > 0 ? durableEvents[durableEvents.length - 1]!.createdAtMs : 0
  const lastDeltaMs =
    deltaEvents.length > 0 ? deltaEvents[deltaEvents.length - 1]!.createdAtMs : 0
  const latestTurnActivityMs = Math.max(
    lastDurableEventMs,
    lastDeltaMs,
    latestTurn?.updatedMs ?? 0
  )
  const effectiveActivityMs =
    latestTurnActivityMs > 0 ? latestTurnActivityMs : (conv?.updatedMs ?? 0)

  const effectiveNowMs = opts?.nowMs ?? Date.now()
  const folded = foldCloudEventsToSnapshot(
    sessionId,
    conv
      ? {
        title: conv.title,
        workspace: conv.workspace,
        lastEventId: conv.lastEventSeq,
        updatedAtMs: conv.updatedMs,
        ...(conv.teamId !== undefined ? { teamId: conv.teamId } : {}),
        ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {})
      }
      : null,
    [...durableEvents, ...deltaEvents],
    {
      defaultCwd: conv?.workspace || latestTurn?.workspace || "",
      defaultModel,
      workerPid: null,
      nowMs: effectiveNowMs
    }
  )

  const effectiveSeq = Math.max(
    folded.seq,
    (conv?.lastEventSeq ?? 0) + payload.streamDeltas.length
  )

  let effectiveStatus = folded.status
  if (latestTurn !== null) {
    const hasTerminalForLatest = payload.events.some(
      (ev) =>
        ev.turnId === latestTurn.turnId &&
        (ev.kind === "completed" || ev.kind === "failed" || ev.kind === "cancelled")
    )
    if (!hasTerminalForLatest) {
      if (
        latestTurn.state === TURN_STATE_WAITING_APPROVAL &&
        !isTurnActivityStale(effectiveActivityMs, {
          nowMs: opts?.nowMs,
          waitingApproval: true
        })
      ) {
        effectiveStatus = "waiting_approval"
      } else if (
        latestTurn.state === TURN_STATE_RUNNING &&
        effectiveStatus === "ready" &&
        !isTurnActivityStale(effectiveActivityMs, { nowMs: opts?.nowMs })
      ) {
        effectiveStatus = "running"
      }
    }
  }

  if (
    (effectiveStatus === "running" || effectiveStatus === "waiting_approval") &&
    isTurnActivityStale(effectiveActivityMs, {
      nowMs: opts?.nowMs,
      waitingApproval: effectiveStatus === "waiting_approval"
    })
  ) {
    const settledMessages = folded.messages.map((m) =>
      m.streaming
        ? settleMessageActivity(m, {
          ending: m.ending ?? "interrupted",
          nowMs: effectiveActivityMs,
          markUnfinishedInterrupted: true
        })
        : m
    )
    return {
      ...folded,
      seq: effectiveSeq,
      status: "ready",
      messages: settledMessages,
      pendingPermit: null,
      phase: null,
      phaseDetail: null
    }
  }

  return {
    ...folded,
    seq: effectiveSeq,
    status: effectiveStatus
  }
}

export const createSseSessionStream = (
  sessionId: string,
  opts?: {
    readonly onSnapshot?: ((snap: SessionSnapshot) => void) | undefined
  }
): Stream.Stream<SessionSnapshot, SessionStreamError> =>
  Stream.callback<SessionSnapshot, SessionStreamError>((queue) =>
    Effect.gen(function*() {
      const controller = new AbortController()
      let activeAttempt: AbortController | null = null
      let wakeSleep: (() => void) | null = null
      let lastActivityAt = Date.now()
      let lastSnapshot: SessionSnapshot | null = null
      let wasHidden = typeof document !== "undefined" && document.visibilityState === "hidden"
      let resyncing = false

      const encodedId = encodeURIComponent(sessionId)
      const streamUrl = `/api/sessions/${encodedId}/stream`
      const snapshotUrl = `/api/sessions/${encodedId}/snapshot`

      const emit = (snap: SessionSnapshot) => {
        lastSnapshot = snap
        opts?.onSnapshot?.(snap)
        Queue.offerUnsafe(queue, snap)
      }

      const sleepInterruptible = (ms: number): Promise<void> =>
        new Promise((resolve) => {
          if (controller.signal.aborted) {
            resolve()
            return
          }
          const finish = () => {
            clearTimeout(timer)
            controller.signal.removeEventListener("abort", finish)
            if (wakeSleep === finish) wakeSleep = null
            resolve()
          }
          wakeSleep = finish
          const timer = setTimeout(finish, ms)
          controller.signal.addEventListener("abort", finish, { once: true })
        })

      const recycleStream = () => {
        wakeSleep?.()
        activeAttempt?.abort()
      }

      const checkSnapshotOnResume = async () => {
        if (controller.signal.aborted || resyncing) return
        resyncing = true
        try {
          const res = await fetch(snapshotUrl, {
            headers: { accept: "application/json" },
            cache: "no-store",
            signal: controller.signal
          })
          if (!res.ok || controller.signal.aborted) return
          const snap = await decodeResponseJson(res, SessionSnapshot)
          if (snapshotProgressed(lastSnapshot, snap)) {
            lastActivityAt = Date.now()
            emit(snap)
            recycleStream()
          }
        } catch {
          // best-effort catch-up; reconnect loop handles hard failures
        } finally {
          resyncing = false
        }
      }

      const onVisibilityChange = () => {
        if (typeof document === "undefined") return
        if (document.visibilityState === "hidden") {
          wasHidden = true
          return
        }
        if (document.visibilityState === "visible") {
          const stale = Date.now() - lastActivityAt > VISIBLE_RESYNC_STALE_MS
          if (wakeSleep !== null || stale) {
            wasHidden = false
            recycleStream()
            return
          }
          if (wasHidden) {
            wasHidden = false
            void checkSnapshotOnResume()
          }
        }
      }

      const onOnline = () => {
        recycleStream()
      }

      const watchdog = setInterval(() => {
        if (controller.signal.aborted) return
        if (activeAttempt !== null && Date.now() - lastActivityAt > STALE_STREAM_MS) {
          activeAttempt.abort()
        }
      }, 10_000)

      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", onVisibilityChange)
      }
      if (typeof window !== "undefined") {
        window.addEventListener("online", onOnline)
      }

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          clearInterval(watchdog)
          if (typeof document !== "undefined") {
            document.removeEventListener("visibilitychange", onVisibilityChange)
          }
          if (typeof window !== "undefined") {
            window.removeEventListener("online", onOnline)
          }
          controller.abort()
          activeAttempt?.abort()
          wakeSleep?.()
        })
      )

      const pump = async () => {
        let consecutiveFailures = 0
        let retryDelayMs = INITIAL_RETRY_DELAY_MS

        while (!controller.signal.aborted) {
          const attempt = new AbortController()
          activeAttempt = attempt
          const onRootAbort = () => attempt.abort()
          controller.signal.addEventListener("abort", onRootAbort, { once: true })
          let gotFrameThisAttempt = false

          try {
            lastActivityAt = Date.now()
            const response = await fetch(streamUrl, {
              headers: { accept: "text/event-stream" },
              cache: "no-store",
              signal: attempt.signal
            })

            if (response.status === 401 || response.status === 403) {
              await Effect.runPromise(
                Queue.fail(queue, streamError(`Stream unauthorized (${response.status})`))
              )
              return
            }

            if (!response.ok || !response.body) {
              throw new Error(`Stream failed (${response.status})`)
            }

            const reader = response.body.getReader()
            const decoder = new TextDecoder()
            let buffer = ""

            try {
              while (!attempt.signal.aborted && !controller.signal.aborted) {
                const { done, value } = await reader.read()
                if (done) break
                lastActivityAt = Date.now()
                buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n")
                let boundary = buffer.indexOf("\n\n")
                while (boundary !== -1) {
                  const rawFrame = buffer.slice(0, boundary)
                  buffer = buffer.slice(boundary + 2)
                  const dataLines = rawFrame
                    .split("\n")
                    .filter((line) => line.startsWith("data:"))
                    .map((line) => (line.startsWith("data: ") ? line.slice(6) : line.slice(5)))
                  if (dataLines.length > 0) {
                    try {
                      const parsed = Schema.decodeUnknownSync(SessionSnapshotFromJson)(
                        dataLines.join("\n")
                      )
                      gotFrameThisAttempt = true
                      consecutiveFailures = 0
                      retryDelayMs = INITIAL_RETRY_DELAY_MS
                      emit(parsed)
                    } catch {
                      // ignore malformed keepalive or partial frame
                    }
                  }
                  boundary = buffer.indexOf("\n\n")
                }
              }
            } finally {
              await reader.cancel().catch(() => undefined)
            }

            if (controller.signal.aborted) break
            await sleepInterruptible(gotFrameThisAttempt ? CLEAN_RECONNECT_DELAY_MS : retryDelayMs)
            if (!gotFrameThisAttempt) {
              retryDelayMs = Math.min(MAX_RETRY_DELAY_MS, retryDelayMs * 2)
            }
          } catch (err) {
            if (controller.signal.aborted) break
            if (attempt.signal.aborted) {
              continue
            }
            consecutiveFailures += 1
            if (lastSnapshot === null && consecutiveFailures >= MAX_INITIAL_FAILURES) {
              await Effect.runPromise(
                Queue.fail(
                  queue,
                  streamError(err instanceof Error ? err.message : String(err))
                )
              )
              return
            }
            await sleepInterruptible(retryDelayMs)
            retryDelayMs = Math.min(MAX_RETRY_DELAY_MS, retryDelayMs * 2)
          } finally {
            controller.signal.removeEventListener("abort", onRootAbort)
            if (activeAttempt === attempt) activeAttempt = null
          }
        }

        await Effect.runPromise(Queue.end(queue))
      }

      void pump()
    })
  )

const isCacheableSnapshot = (snap: SessionSnapshot | null): snap is SessionSnapshot =>
  snap !== null &&
  (snap.seq > 0 || snap.messages.length > 0 || snap.title.trim().length > 0)

export const makeConvexSessionStream = (
  convex: typeof ConvexBrowserClient.Service,
  cache: typeof LocalCache.Service,
  sessionId: string
): Stream.Stream<SessionSnapshot, SessionStreamError> =>
  Stream.unwrap(
    Effect.gen(function*() {
      const hintedAccount = yield* cache.getLastAccountId()
      const rawCachedHint =
        hintedAccount !== null
          ? yield* cache.getSnapshot(hintedAccount, sessionId)
          : null
      const cachedHintSnap = isCacheableSnapshot(rawCachedHint) ? rawCachedHint : null

      const liveStream = Stream.unwrap(
        Effect.gen(function*() {
          const conn = yield* convex.getClient()
          if (conn === null) {
            return createSseSessionStream(sessionId, {
              onSnapshot: (snap) => {
                if (hintedAccount !== null && isCacheableSnapshot(snap)) {
                  void Effect.runPromise(
                    cache.setSnapshot(hintedAccount, sessionId, snap).pipe(Effect.ignore)
                  )
                }
              }
            })
          }

          yield* cache.setLastAccountId(conn.accountId).pipe(Effect.ignore)

          const rawAcctCached =
            cachedHintSnap === null && conn.accountId !== hintedAccount
              ? yield* cache.getSnapshot(conn.accountId, sessionId)
              : null
          const acctCached = isCacheableSnapshot(rawAcctCached) ? rawAcctCached : null

          const reactive = conn.client
            .reactiveQuery(refs.public.snapshots.getSessionSnapshot, {
              conversationId: sessionId
            })
            .pipe(
              Stream.map((payload) =>
                foldConvexSnapshotToSessionSnapshot(sessionId, payload)
              ),
              Stream.tap((snap) =>
                isCacheableSnapshot(snap)
                  ? cache.setSnapshot(conn.accountId, sessionId, snap).pipe(Effect.ignore)
                  : Effect.void
              ),
              Stream.catch(() =>
                createSseSessionStream(sessionId, {
                  onSnapshot: (snap) => {
                    if (isCacheableSnapshot(snap)) {
                      void Effect.runPromise(
                        cache.setSnapshot(conn.accountId, sessionId, snap).pipe(Effect.ignore)
                      )
                    }
                  }
                })
              )
            )

          return acctCached !== null
            ? Stream.concat(Stream.succeed(acctCached), reactive)
            : reactive
        })
      )

      return cachedHintSnap !== null
        ? Stream.concat(Stream.succeed(cachedHintSnap), liveStream)
        : liveStream
    })
  )

export class SessionStream extends Query.StreamService<SessionStream>()(
  "oa-spike/SessionStream",
  {
    args: { sessionId: Schema.String },
    success: SessionSnapshot,
    error: SessionStreamError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerSse: Layer.Layer<SessionStream> = this.toLayer(({ sessionId }) =>
    createSseSessionStream(sessionId)
  )

  /**
   * Reactive Convex WebSocket + IndexedDB zero-spinner stream layer:
   *  1. Emits cached `SessionSnapshot` from `LocalCache` immediately if present (<100ms).
   *  2. Streams live updates from `@confect/js` `WebSocketClient.reactiveQuery(refs.public.snapshots.getSessionSnapshot, ...)`,
   *     folding into `SessionSnapshot` and persisting every update back to `LocalCache`.
   *  3. Automatically falls back to SSE when Convex is unconfigured or auth token is unavailable.
   */
  static readonly layerConvex: Layer.Layer<
    SessionStream,
    never,
    ConvexBrowserClient | LocalCache
  > = this.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      const cache = yield* LocalCache

      return ({ sessionId }) => makeConvexSessionStream(convex, cache, sessionId)
    })
  )

  static readonly layerBrowser: Layer.Layer<SessionStream> = Layer.unwrap(
    Effect.sync(() => {
      if (readViteConvexUrl() !== null) {
        return SessionStream.layerConvex.pipe(
          Layer.provide(
            Layer.mergeAll(ConvexBrowserClient.layerBrowser, LocalCache.layerBrowser)
          )
        )
      }
      return SessionStream.layerSse
    })
  )

  static readonly layerSsr = this.toLayer(({ sessionId }) =>
    Stream.succeed<SessionSnapshot>({
      sessionId,
      seq: 0,
      status: "starting",
      activeTurn: 0,
      title: "",
      cwd: "",
      model: "google/gemini-4-neon",
      messages: [],
      pendingPermit: null,
      todos: [],
      stats: null,
      lastError: null,
      workerPid: null
    })
  )
}
