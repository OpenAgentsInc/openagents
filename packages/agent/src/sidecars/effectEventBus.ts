// Firm reason: 6 (Effect v4 PubSub-backed typed event hub replacing Node EventEmitter across sidecars #14517).
import { PubSub, Stream } from "effect"
import { agentEnvRuntime } from "../agentEnvConfig.ts"

export interface EffectPubSubEventEnvelope {
  readonly event: string
  readonly payload: unknown
}

/**
 * Effect `PubSub`-backed event dispatcher replacing Node `EventEmitter` across
 * sidecar stores and supervisors (#14517). Exposes reactive `eventStream()` for
 * Effect consumers alongside lightweight `.on()` / `.off()` / `.once()` adapters
 * for imperative callers without inheriting `node:events` `EventEmitter`.
 */
export class EffectPubSubEmitter {
  private readonly pubsub: PubSub.PubSub<EffectPubSubEventEnvelope>
  private readonly listenersByEvent = new Map<string, Set<(...args: Array<any>) => void>>()

  constructor(capacity = 128) {
    this.pubsub = agentEnvRuntime.runSync(PubSub.sliding<EffectPubSubEventEnvelope>(capacity))
  }

  /** Reactive Effect `Stream` of all events published on this emitter. */
  get allEventsStream(): Stream.Stream<EffectPubSubEventEnvelope> {
    return Stream.fromPubSub(this.pubsub)
  }

  /** Reactive Effect `Stream` filtered to a specific event name. */
  eventStream<T = unknown>(event: string): Stream.Stream<T> {
    return Stream.fromPubSub(this.pubsub).pipe(
      Stream.filter((env) => env.event === event),
      Stream.map((env) => env.payload as T)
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
    PubSub.publishUnsafe(this.pubsub, {
      event,
      payload: args.length <= 1 ? args[0] : args
    })
    const set = this.listenersByEvent.get(event)
    if (!set || set.size === 0) return false
    for (const listener of [...set]) {
      listener(...args)
    }
    return true
  }
}
