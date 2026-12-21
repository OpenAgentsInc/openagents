// Firm reason: 6 (Effect v4 Stream-backed typed event hub replacing Node EventEmitter across sidecars #14517).
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"

export interface EffectPubSubEventEnvelope {
  readonly event: string
  readonly payload: unknown
}

/**
 * Effect `Stream`-backed event dispatcher replacing Node `EventEmitter` across
 * sidecar stores and supervisors (#14517). Exposes reactive `eventStream()` for
 * Effect consumers alongside lightweight `.on()` / `.off()` / `.once()` adapters
 * for imperative callers without inheriting `node:events` `EventEmitter`.
 */
export class EffectPubSubEmitter {
  private readonly capacity: number
  private readonly listenersByEvent = new Map<string, Set<(...args: Array<any>) => void>>()
  private readonly wildcardListeners = new Set<(env: EffectPubSubEventEnvelope) => void>()
  private readonly streamClosers = new Set<() => void>()
  private streamsShutdown = false

  constructor(capacity = 128) {
    this.capacity = Math.max(1, Math.floor(capacity))
  }

  shutdownEventStreams(): void {
    if (this.streamsShutdown) return
    this.streamsShutdown = true
    for (const close of [...this.streamClosers]) {
      close()
    }
    this.streamClosers.clear()
  }

  /** Reactive Effect `Stream` of all events published on this emitter. */
  get allEventsStream(): Stream.Stream<EffectPubSubEventEnvelope> {
    const cap = this.capacity
    return Stream.callback<EffectPubSubEventEnvelope>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (this.streamsShutdown) {
              Queue.endUnsafe(queue)
              return () => {}
            }
            const onAny = (env: EffectPubSubEventEnvelope) => {
              Queue.offerUnsafe(queue, env)
            }
            const closeQueue = () => {
              Queue.endUnsafe(queue)
            }
            this.wildcardListeners.add(onAny)
            this.streamClosers.add(closeQueue)
            return () => {
              this.wildcardListeners.delete(onAny)
              this.streamClosers.delete(closeQueue)
            }
          }),
          (cleanup) => Effect.sync(cleanup)
        ),
      { bufferSize: cap, strategy: "sliding" }
    )
  }

  /** Reactive Effect `Stream` filtered to a specific event name. */
  eventStream<T = unknown>(event: string): Stream.Stream<T> {
    const cap = this.capacity
    return Stream.callback<T>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (this.streamsShutdown) {
              Queue.endUnsafe(queue)
              return () => {}
            }
            const onEv = (payload: T) => {
              Queue.offerUnsafe(queue, payload)
            }
            const closeQueue = () => {
              Queue.endUnsafe(queue)
            }
            this.on(event, onEv)
            this.streamClosers.add(closeQueue)
            return () => {
              this.off(event, onEv)
              this.streamClosers.delete(closeQueue)
            }
          }),
          (cleanup) => Effect.sync(cleanup)
        ),
      { bufferSize: cap, strategy: "sliding" }
    )
  }

  on(event: string, listener: (...args: Array<any>) => void): this {
    let set = this.listenersByEvent.get(event)
    if (!set) {
      set = new Set()
      this.listenersByEvent.set(event, set)
    }
    set.add(listener)
    return this
  }

  once(event: string, listener: (...args: Array<any>) => void): this {
    const wrapped = (...args: Array<any>) => {
      this.off(event, wrapped)
      listener(...args)
    }
    return this.on(event, wrapped)
  }

  off(event: string, listener: (...args: Array<any>) => void): this {
    this.listenersByEvent.get(event)?.delete(listener)
    return this
  }

  removeListener(event: string, listener: (...args: Array<any>) => void): this {
    return this.off(event, listener)
  }

  removeAllListeners(event?: string): this {
    if (event === undefined) {
      this.listenersByEvent.clear()
    } else {
      this.listenersByEvent.delete(event)
    }
    return this
  }

  listenerCount(event: string): number {
    return this.listenersByEvent.get(event)?.size ?? 0
  }

  emit(event: string, ...args: ReadonlyArray<unknown>): boolean {
    if (this.wildcardListeners.size > 0) {
      const env: EffectPubSubEventEnvelope = {
        event,
        payload: args.length <= 1 ? args[0] : args
      }
      for (const listener of [...this.wildcardListeners]) {
        listener(env)
      }
    }
    const set = this.listenersByEvent.get(event)
    if (!set || set.size === 0) return false
    for (const listener of [...set]) {
      listener(...args)
    }
    return true
  }
}
