import { Query } from "effect/ui"
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import { TURN_STATE_COMPLETED, TURN_STATE_FAILED } from "@openagentsinc/shared/turn-recovery.ts"
import { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  ConvexBrowserClient,
  readViteConvexUrl,
  subscribeClientStreamChannel,
  watchClientQuery
} from "../services/ConvexClientLayer.ts"
import { decodeResponseJson } from "../services/fetchSchemaJson.ts"
import { LocalCache } from "../services/LocalCache.ts"
import {
  foldConvexSnapshotToSessionSnapshot,
  type SessionSnapshotPayload,
  type SessionSnapshotStreamDeltaPayload
} from "../services/SharedSyncNormalizer.ts"
import { snapshotPayloadHasVaultV2Ciphertext } from "../services/kmsHydrationBridge.ts"

export { foldConvexSnapshotToSessionSnapshot }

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

      const pump = Effect.gen(function*() {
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
            const fetchOutcome = yield* Effect.promise(async () => {
              try {
                const response = await fetch(streamUrl, {
                  headers: { accept: "text/event-stream" },
                  cache: "no-store",
                  signal: attempt.signal
                })

                if (response.status === 401 || response.status === 403) {
                  return { _tag: "Unauthorized" as const, status: response.status }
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

                return { _tag: "Ended" as const }
              } catch (err) {
                return { _tag: "Failed" as const, err }
              }
            })

            if (fetchOutcome._tag === "Unauthorized") {
              yield* Queue.fail(queue, streamError(`Stream unauthorized (${fetchOutcome.status})`))
              return
            }

            if (fetchOutcome._tag === "Failed") {
              if (controller.signal.aborted) break
              if (attempt.signal.aborted) {
                continue
              }
              consecutiveFailures += 1
              if (lastSnapshot === null && consecutiveFailures >= MAX_INITIAL_FAILURES) {
                const detail =
                  fetchOutcome.err instanceof Error
                    ? fetchOutcome.err.message
                    : String(fetchOutcome.err)
                yield* Queue.fail(queue, streamError(detail))
                return
              }
              yield* Effect.promise(() => sleepInterruptible(retryDelayMs))
              retryDelayMs = Math.min(MAX_RETRY_DELAY_MS, retryDelayMs * 2)
              continue
            }

            if (controller.signal.aborted) break
            yield* Effect.promise(() =>
              sleepInterruptible(gotFrameThisAttempt ? CLEAN_RECONNECT_DELAY_MS : retryDelayMs)
            )
            if (!gotFrameThisAttempt) {
              retryDelayMs = Math.min(MAX_RETRY_DELAY_MS, retryDelayMs * 2)
            }
          } finally {
            controller.signal.removeEventListener("abort", onRootAbort)
            if (activeAttempt === attempt) activeAttempt = null
          }
        }

        yield* Queue.end(queue)
      })

      yield* Effect.forkScoped(pump)
    })
  )

const isCacheableSnapshot = (snap: SessionSnapshot | null): snap is SessionSnapshot =>
  snap !== null &&
  (snap.seq > 0 || snap.messages.length > 0 || snap.title.trim().length > 0)

/**
 * Fetches the server-decrypted snapshot. Encrypted (`oa_v2:`) chats can only be
 * shown from this endpoint, so a chat opened without a cached copy starts this
 * request right away instead of waiting for the Convex payload first.
 */
const fetchServerSnapshot = async (sessionId: string): Promise<SessionSnapshot | null> => {
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/snapshot`, {
      headers: { accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store"
    })
    if (!res.ok) return null
    return await decodeResponseJson(res, SessionSnapshot)
  } catch {
    return null
  }
}

const payloadEventCount = (payload: unknown): number => {
  const events = (payload as { readonly events?: unknown } | null)?.events
  return Array.isArray(events) ? events.length : 0
}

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

      // Without a cached copy, the server snapshot is fetched in parallel with the first
      // Convex payload so the transcript shows after one round trip, not two in a row.
      let earlySnapshot: Promise<SessionSnapshot | null> | null = null
      let resolveFirstEarly: (p: Promise<SessionSnapshot | null> | null) => void = () => {}
      const firstEarly = new Promise<Promise<SessionSnapshot | null> | null>((resolve) => {
        resolveFirstEarly = resolve
      })
      let liveShowedMessages = false
      const takeEarlySnapshot = (): Promise<SessionSnapshot | null> | null => {
        const pending = earlySnapshot
        earlySnapshot = null
        return pending
      }

      const liveStream = Stream.unwrap(
        Effect.gen(function*() {
          const conn = yield* convex.getClient()
          if (conn !== null && cachedHintSnap === null) {
            earlySnapshot = fetchServerSnapshot(sessionId)
          }
          resolveFirstEarly(earlySnapshot)
          if (conn === null) {
            return createSseSessionStream(sessionId).pipe(
              Stream.tap((snap) =>
                hintedAccount !== null && isCacheableSnapshot(snap)
                  ? cache.setSnapshot(hintedAccount, sessionId, snap).pipe(Effect.ignore)
                  : Effect.void
              )
            )
          }

          yield* cache.setLastAccountId(conn.accountId).pipe(Effect.ignore)

          const rawAcctCached =
            cachedHintSnap === null && conn.accountId !== hintedAccount
              ? yield* cache.getSnapshot(conn.accountId, sessionId)
              : null
          const acctCached = isCacheableSnapshot(rawAcctCached) ? rawAcctCached : null

          let latestPayload: SessionSnapshotPayload = {
            conversation: null,
            events: [],
            streamDeltas: [],
            latestTurn: null
          }
          const bufferedChannelDeltas: Array<SessionSnapshotStreamDeltaPayload> = []

          const combineWithChannelDeltas = (
            base: SessionSnapshotPayload
          ): SessionSnapshotPayload => {
            if (bufferedChannelDeltas.length === 0) return base
            if (
              base.latestTurn !== null &&
              (base.latestTurn.state === TURN_STATE_COMPLETED ||
                base.latestTurn.state === TURN_STATE_FAILED)
            ) {
              return base
            }
            const seen = new Set<string>()
            const merged: Array<SessionSnapshotStreamDeltaPayload> = []
            for (const d of base.streamDeltas) {
              seen.add(`${d.turnId}:${d.deltaSeq}:${d.text}`)
              merged.push(d)
            }
            for (const d of bufferedChannelDeltas) {
              if (base.latestTurn?.turnId && d.turnId !== base.latestTurn.turnId) continue
              const key = `${d.turnId}:${d.deltaSeq}:${d.text}`
              if (!seen.has(key)) {
                seen.add(key)
                merged.push(d)
              }
            }
            return { ...base, streamDeltas: merged }
          }

          const snapshotPayloads = watchClientQuery<SessionSnapshotPayload>(
            conn,
            "snapshots:getSessionSnapshot",
            { conversationId: sessionId }
          ).pipe(
            Stream.map((payload) => {
              latestPayload = payload
              if (
                payload.latestTurn !== null &&
                (payload.latestTurn.state === TURN_STATE_COMPLETED ||
                  payload.latestTurn.state === TURN_STATE_FAILED)
              ) {
                bufferedChannelDeltas.length = 0
                return payload
              }
              return combineWithChannelDeltas(payload)
            })
          )

          const channelPayloads = subscribeClientStreamChannel<{
            readonly conversationId?: string | undefined
            readonly turnId?: string | undefined
            readonly deltaSeq?: number | undefined
            readonly kind?: string | undefined
            readonly text?: string | undefined
            readonly createdMs?: number | undefined
          }>(conn, sessionId).pipe(
            Stream.filter(
              (ev) =>
                Boolean(ev.payload) &&
                typeof ev.payload.text === "string" &&
                ev.payload.text.length > 0 &&
                (ev.payload.kind === "text_delta" || ev.payload.kind === "thinking_delta")
            ),
            Stream.map((ev) => {
              const p = ev.payload
              const now = typeof p.createdMs === "number" ? p.createdMs : Date.now()
              const turnId = typeof p.turnId === "string" && p.turnId.length > 0
                ? p.turnId
                : latestPayload.latestTurn?.turnId ?? "turn_live"
              bufferedChannelDeltas.push({
                conversationId: sessionId,
                turnId,
                deltaSeq:
                  typeof p.deltaSeq === "number" ? p.deltaSeq : bufferedChannelDeltas.length + 1,
                kind: p.kind === "thinking_delta" ? "thinking_delta" : "text_delta",
                text: p.text ?? "",
                createdMs: now
              })
              if (bufferedChannelDeltas.length > 256) {
                bufferedChannelDeltas.splice(0, bufferedChannelDeltas.length - 256)
              }
              const base: SessionSnapshotPayload =
                latestPayload.latestTurn !== null
                  ? latestPayload
                  : {
                      ...latestPayload,
                      latestTurn: {
                        turnId,
                        state: 1,
                        createdMs: now,
                        updatedMs: now
                      }
                    }
              return combineWithChannelDeltas(base)
            }),
            Stream.catch(() => Stream.empty)
          )

          const reactive = Stream.merge(snapshotPayloads, channelPayloads).pipe(
            Stream.mapEffect((payload) => {
                const folded = foldConvexSnapshotToSessionSnapshot(sessionId, payload)
                // Encrypted payloads, and payloads whose events fold to nothing readable,
                // are shown from the server snapshot. Never show them as an empty chat.
                const needsServer =
                  snapshotPayloadHasVaultV2Ciphertext(payload) ||
                  (folded.messages.length === 0 && payloadEventCount(payload) > 0)
                if (!needsServer) {
                  return Effect.succeed(folded)
                }
                const pending = takeEarlySnapshot()
                return Effect.tryPromise({
                  try: async () => {
                    const early = pending !== null ? await pending : null
                    if (early !== null) return early
                    const res = await fetch(
                      `/api/sessions/${encodeURIComponent(sessionId)}/snapshot`,
                      {
                        headers: { accept: "application/json" },
                        credentials: "same-origin",
                        cache: "no-store"
                      }
                    )
                    if (!res.ok) {
                      return foldConvexSnapshotToSessionSnapshot(sessionId, payload)
                    }
                    return await decodeResponseJson(res, SessionSnapshot)
                  },
                  catch: () => foldConvexSnapshotToSessionSnapshot(sessionId, payload)
                }).pipe(
                  Effect.catch((fallback) => Effect.succeed(fallback))
                )
              }),
              Stream.tap((snap) => {
                if (snap.messages.length > 0) liveShowedMessages = true
                return isCacheableSnapshot(snap)
                  ? cache.setSnapshot(conn.accountId, sessionId, snap).pipe(Effect.ignore)
                  : Effect.void
              }),
              Stream.catch(() =>
                createSseSessionStream(sessionId).pipe(
                  Stream.tap((snap) =>
                    isCacheableSnapshot(snap)
                      ? cache.setSnapshot(conn.accountId, sessionId, snap).pipe(Effect.ignore)
                      : Effect.void
                  )
                )
              )
            )

          return acctCached !== null
            ? Stream.concat(Stream.succeed(acctCached), reactive)
            : reactive
        })
      )

      if (cachedHintSnap !== null) {
        return Stream.concat(Stream.succeed(cachedHintSnap), liveStream)
      }
      // Show the server snapshot as soon as it lands, unless live data got there first.
      const earlyStream = Stream.fromEffect(
        Effect.promise(async () => {
          const pending = await Promise.race([
            firstEarly,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000))
          ])
          return pending === null ? null : await pending
        })
      ).pipe(
        Stream.filter(
          (snap): snap is SessionSnapshot =>
            snap !== null && snap.messages.length > 0 && !liveShowedMessages
        )
      )
      return Stream.merge(earlyStream, liveStream)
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
   * Reactive Effuse WebSocket + IndexedDB zero-spinner stream layer:
   *  1. Emits cached `SessionSnapshot` from `LocalCache` immediately if present (<100ms).
   *  2. Streams live updates from `EffuseLiveClientLayer` (`snapshots:getSessionSnapshot` +
   *     `conversations.{id}.stream`), folding into `SessionSnapshot` and persisting to `LocalCache`.
   *  3. Automatically falls back to SSE when unauthenticated or offline.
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
