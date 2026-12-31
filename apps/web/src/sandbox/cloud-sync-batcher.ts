/**
 * Fiber-native `/_effuse/ws` `desktop:watchExec` reactive subscription helpers and
 * `250 ms` debounced `StreamDeltaBatcher` for `cloud-sync-client.ts` (`#15136`, `EC-M3b`).
 *
 * Pure Node 24 + erasable TypeScript (`node --experimental-strip-types` safe, `0` `convex/*` imports).
 */
import {
  Context,
  Duration,
  Effect,
  Fiber,
  Layer,
  ManagedRuntime,
  Option,
  Semaphore
} from "effect"
import type {
  EffuseLiveClient,
  EffuseLiveQueryErrorFrame,
  EffuseLiveQuerySnapshotFrame
} from "@openagentsinc/server-core/liveClient.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  CLOUD_SYNC_INLINE_EVENT_CAP_BYTES,
  CloudSyncBridgeError,
  DEFAULT_STREAM_DELTA_DEBOUNCE_MS,
  splitUtf8ByCap,
  TERMINAL_EXEC_STATUSES,
  utf8ByteLength,
  type CloudSyncDesktopExecDoc,
  type CloudSyncStreamDeltaDoc,
  type CloudSyncWsClientLike,
  type StreamDeltaKind
} from "./cloud-sync-types.ts"

/**
 * Fiber-native `/_effuse/ws` `desktop:watchExec` subscription waiter honoring `TestClock`,
 * reconnecting automatically across transient WS drops, and unsubscribing on completion,
 * timeout, or fiber interruption.
 */
export const watchDesktopExecLiveEffect = (
  liveClient: Pick<EffuseLiveClient, "connect" | "watchQuery">,
  execId: string,
  timeoutMs: number,
  accountId?: string | undefined
): Effect.Effect<CloudSyncDesktopExecDoc, CloudSyncBridgeError> =>
  Effect.callback<CloudSyncDesktopExecDoc, CloudSyncBridgeError>((resume) => {
    let settled = false
    let unsub: (() => void) | null = null
    const cleanup = () => {
      const fn = unsub
      unsub = null
      if (!fn) return
      try {
        fn()
      } catch (err) {
        recordNonFatalError("cloud-sync-client", err, "watchDesktopExecLive.unsub")
      }
    }
    const done = (effect: Effect.Effect<CloudSyncDesktopExecDoc, CloudSyncBridgeError>) => {
      if (settled) return
      settled = true
      cleanup()
      resume(effect)
    }

    const queryArgs: Record<string, unknown> = {
      execId,
      ...(accountId && accountId.trim().length > 0 ? { accountId: accountId.trim() } : {})
    }

    unsub = liveClient.watchQuery<CloudSyncDesktopExecDoc | null>("desktop:watchExec", queryArgs, {
      onSnapshot: (snap: EffuseLiveQuerySnapshotFrame<CloudSyncDesktopExecDoc | null>) => {
        const doc = snap.data
        if (doc !== null && typeof doc === "object" && TERMINAL_EXEC_STATUSES.has(doc.status)) {
          done(Effect.succeed(doc))
        }
      },
      onError: (err: EffuseLiveQueryErrorFrame) => {
        done(
          Effect.fail(
            new CloudSyncBridgeError(
              `desktop:watchExec subscription error (${err.code}): ${err.message}`,
              {
                status: err.code === "unauthorized" ? 403 : 502,
                path: "desktop:watchExec",
                retryable: err.code !== "unauthorized"
              }
            )
          )
        )
      }
    })

    if (settled) {
      cleanup()
      return Effect.void
    }

    void liveClient.connect().catch((err: unknown) => {
      done(
        Effect.fail(
          new CloudSyncBridgeError(
            `desktop:watchExec WebSocket connect failed: ${err instanceof Error ? err.message : String(err)}`,
            { status: 502, path: "desktop:watchExec", retryable: true }
          )
        )
      )
    })

    return Effect.sync(cleanup)
  }).pipe(
    Effect.timeoutOption(Duration.millis(Math.max(1, timeoutMs))),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new CloudSyncBridgeError(
              `Timed out waiting for desktop exec "${execId}" after ${timeoutMs}ms`,
              { status: 504, path: "desktop:watchExec", retryable: false }
            )
          ),
        onSome: Effect.succeed
      })
    )
  )

/**
 * Interruptible fiber-native `desktop:watchExec` subscription waiter supporting both
 * `EffuseLiveClient` (`watchQuery`) and callback adapters (`onUpdate`), honoring `TestClock`.
 */
export const watchDesktopExecSubscriptionEffect = (
  wsClient: Pick<EffuseLiveClient, "watchQuery"> | Pick<CloudSyncWsClientLike, "onUpdate">,
  queryRef: unknown,
  execId: string,
  timeoutMs: number,
  accountId?: string | undefined
): Effect.Effect<CloudSyncDesktopExecDoc, CloudSyncBridgeError> =>
  Effect.callback<CloudSyncDesktopExecDoc, CloudSyncBridgeError>((resume) => {
    let settled = false
    let unsub: (() => void) | null = null
    const cleanup = () => {
      const fn = unsub
      unsub = null
      if (!fn) return
      try {
        fn()
      } catch (err) {
        recordNonFatalError("cloud-sync-client", err, "watchDesktopExec.unsub")
      }
    }
    const done = (effect: Effect.Effect<CloudSyncDesktopExecDoc, CloudSyncBridgeError>) => {
      if (settled) return
      settled = true
      cleanup()
      resume(effect)
    }

    const args: Record<string, unknown> = {
      execId,
      ...(accountId && accountId.trim().length > 0 ? { accountId: accountId.trim() } : {})
    }

    if ("watchQuery" in wsClient) {
      const queryName =
        typeof queryRef === "string" && queryRef.length > 0 ? queryRef : "desktop:watchExec"
      unsub = wsClient.watchQuery(queryName, args, {
        onSnapshot: (snap) => {
          const result = snap.data
          if (result === null || result === undefined || typeof result !== "object") return
          const doc = result as CloudSyncDesktopExecDoc
          if (TERMINAL_EXEC_STATUSES.has(doc.status)) {
            done(Effect.succeed(doc))
          }
        },
        onError: (err) => {
          done(
            Effect.fail(
              new CloudSyncBridgeError(`desktop:watchExec subscription error: ${err.message}`, {
                status: 502,
                path: "desktop:watchExec",
                retryable: true
              })
            )
          )
        }
      })
    } else {
      const rawUnsub = wsClient.onUpdate(
        queryRef,
        args,
        (result: unknown) => {
          if (result === null || result === undefined || typeof result !== "object") return
          const doc = result as CloudSyncDesktopExecDoc
          if (TERMINAL_EXEC_STATUSES.has(doc.status)) {
            done(Effect.succeed(doc))
          }
        },
        (err: Error) => {
          done(
            Effect.fail(
              new CloudSyncBridgeError(`desktop:watchExec subscription error: ${err.message}`, {
                status: 502,
                path: "desktop:watchExec",
                retryable: true
              })
            )
          )
        }
      )
      unsub = typeof rawUnsub === "function" ? rawUnsub : () => rawUnsub.unsubscribe()
    }

    if (settled) cleanup()
    return Effect.sync(cleanup)
  }).pipe(
    Effect.timeoutOption(Duration.millis(Math.max(1, timeoutMs))),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new CloudSyncBridgeError(
              `Timed out waiting for desktop exec "${execId}" after ${timeoutMs}ms`,
              { status: 504, path: "desktop:watchExec", retryable: false }
            )
          ),
        onSome: Effect.succeed
      })
    )
  )

export interface StreamDeltaAppenderLike {
  appendStreamDelta(params: {
    readonly accountId?: string | undefined
    readonly conversationId: string
    readonly turnId: string
    readonly kind: StreamDeltaKind
    readonly text: string
    readonly deltaSeq?: number | undefined
  }): Promise<CloudSyncStreamDeltaDoc>
}

export interface StreamDeltaBatcherConfig {
  readonly client: StreamDeltaAppenderLike
  readonly accountId?: string | undefined
  readonly conversationId: string
  readonly turnId: string
  readonly debounceMs?: number | undefined
  readonly initialSeq?: number | undefined
  readonly onError?: ((err: unknown) => void) | undefined
}

interface PendingDeltaChunk {
  readonly kind: StreamDeltaKind
  text: string
}

/**
 * Coalesces rapid `MWW_THOUGHT` / `MWW_REPLY` chunks into 250 ms debounced
 * `events:appendStreamDelta` mutations publishing compact chunks to
 * `conversations.{conversationId}.stream` with monotonic `deltaSeq` ordering.
 */
export class StreamDeltaBatcher {
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly flushSemaphore = Semaphore.makeUnsafe(1)
  private readonly client: StreamDeltaAppenderLike
  private readonly accountId?: string | undefined
  private readonly conversationId: string
  private readonly turnId: string
  private readonly debounceMs: number
  private readonly onError?: ((err: unknown) => void) | undefined
  private readonly queue: Array<PendingDeltaChunk> = []
  private debounceFiber: Fiber.Fiber<unknown, never> | null = null
  private nextSeq: number
  private _flushedCount = 0

  constructor(config: StreamDeltaBatcherConfig) {
    this.client = config.client
    this.accountId = config.accountId
    this.conversationId = config.conversationId
    this.turnId = config.turnId
    this.debounceMs = Math.max(10, config.debounceMs ?? DEFAULT_STREAM_DELTA_DEBOUNCE_MS)
    this.onError = config.onError
    this.nextSeq = Math.max(1, config.initialSeq ?? 1)
  }

  get pendingCount(): number {
    return this.queue.length
  }

  get flushedCount(): number {
    return this._flushedCount
  }

  private cancelDebounceFiber(): void {
    if (this.debounceFiber !== null) {
      const fiber = this.debounceFiber
      this.debounceFiber = null
      this.runtime.runFork(Fiber.interrupt(fiber))
    }
  }

  push(kind: StreamDeltaKind, text: string): void {
    if (text.length === 0) return
    const tail = this.queue[this.queue.length - 1]
    if (
      tail &&
      tail.kind === kind &&
      utf8ByteLength(tail.text) + utf8ByteLength(text) <= CLOUD_SYNC_INLINE_EVENT_CAP_BYTES
    ) {
      tail.text += text
    } else {
      this.queue.push({ kind, text })
    }
    if (this.debounceFiber === null) {
      const self = this
      this.debounceFiber = this.runtime.runFork(
        Effect.sleep(Duration.millis(this.debounceMs)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              self.debounceFiber = null
            })
          ),
          Effect.andThen(self.flushEffect()),
          Effect.ignore
        )
      )
    }
  }

  flushEffect(): Effect.Effect<void, CloudSyncBridgeError> {
    const self = this
    return Effect.suspend(() => {
      self.cancelDebounceFiber()
      return self.flushSemaphore.withPermits(1)(
        Effect.gen(function* () {
          while (self.queue.length > 0) {
            const item = self.queue.shift()!
            const chunks = splitUtf8ByCap(item.text, CLOUD_SYNC_INLINE_EVENT_CAP_BYTES)
            const startSeq = self.nextSeq
            self.nextSeq += chunks.length
            const outcome = yield* Effect.tryPromise({
              try: () =>
                self.client.appendStreamDelta({
                  accountId: self.accountId,
                  conversationId: self.conversationId,
                  turnId: self.turnId,
                  kind: item.kind,
                  text: item.text,
                  deltaSeq: startSeq
                }),
              catch: (err) =>
                err instanceof CloudSyncBridgeError
                  ? err
                  : new CloudSyncBridgeError(err instanceof Error ? err.message : String(err), {
                      status: 500,
                      path: "events:appendStreamDelta",
                      retryable: false
                    })
            }).pipe(Effect.result)
            if (outcome._tag === "Success") {
              self._flushedCount += chunks.length
            } else if (self.onError) {
              self.onError(outcome.failure)
            } else {
              return yield* Effect.fail(outcome.failure)
            }
          }
        })
      )
    })
  }

  flush(): Promise<void> {
    return this.runtime.runPromise(this.flushEffect())
  }

  dispose(): void {
    this.cancelDebounceFiber()
    this.queue.length = 0
    void this.runtime.dispose().catch((err) => {
      recordNonFatalError("cloud-sync-client", err, "StreamDeltaBatcher.dispose")
    })
  }
}

export class StreamDeltaBatcherService extends Context.Service<
  StreamDeltaBatcherService,
  StreamDeltaBatcher
>()("openagents/sandbox/StreamDeltaBatcherService") {
  static readonly layer = (
    config: StreamDeltaBatcherConfig
  ): Layer.Layer<StreamDeltaBatcherService> =>
    Layer.effect(
      StreamDeltaBatcherService,
      Effect.acquireRelease(
        Effect.sync(() => new StreamDeltaBatcher(config)),
        (batcher) => Effect.sync(() => batcher.dispose())
      )
    )
}
