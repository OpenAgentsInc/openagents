/**
 * Schema-Typed Domain Events, Synchronous & Queued Listeners, Built-In Framework Lifecycle Events,
 * and Transaction-Safe `afterCommit` Delivery (`#15085`, `docs/events.md`).
 */
import { Context, Effect, Exit, Layer, Option, Ref, Result, Schema } from "effect"
import { Telemetry } from "./telemetry.js"

export interface EventDefinition<S extends Schema.Constraint = Schema.Constraint> {
  readonly _kind: "CoalesceEventDefinition"
  readonly name: string
  readonly schema: S
}

export declare namespace Event {
  export type Payload<E> = E extends EventDefinition<infer S> ? S["Type"] : never
}

export const Event = {
  define: <S extends Schema.Constraint>(
    name: string,
    options: { readonly schema: S }
  ): EventDefinition<S> => ({
    _kind: "CoalesceEventDefinition",
    name,
    schema: options.schema
  })
} as const

export interface QueuedListenerOptions {
  readonly queue?: string | undefined
  readonly tries?: number | undefined
}

export interface AnyListenerDefinition<R = never> {
  readonly _kind: "CoalesceListenerDefinition"
  readonly event: {
    readonly name: string
    readonly schema: Schema.Constraint
  }
  readonly name: string
  readonly queued?: boolean | QueuedListenerOptions | undefined
  readonly afterCommit?: boolean | undefined
  readonly handle: (payload: never) => Effect.Effect<void, never, R>
}

export interface ListenerDefinition<
  S extends Schema.Constraint = Schema.Constraint,
  E = never,
  R = never
> {
  readonly _kind: "CoalesceListenerDefinition"
  readonly event: EventDefinition<S>
  readonly name: string
  readonly queued?: boolean | QueuedListenerOptions | undefined
  readonly afterCommit?: boolean | undefined
  readonly handle: (payload: S["Type"]) => Effect.Effect<void, E, R>
}

export const Listener = {
  define: <S extends Schema.Constraint, E = never, R = never>(
    event: EventDefinition<S>,
    options: {
      readonly name: string
      readonly queued?: boolean | QueuedListenerOptions | undefined
      readonly afterCommit?: boolean | undefined
      readonly handle: (payload: S["Type"]) => Effect.Effect<void, E, R>
    }
  ): ListenerDefinition<S, E, R> => ({
    _kind: "CoalesceListenerDefinition",
    event,
    name: options.name,
    queued: options.queued,
    afterCommit: options.afterCommit,
    handle: options.handle
  })
} as const

export type EventsTransactionOutcome = "committed" | "rolled_back" | "unknown"

export interface TransactionCommitBuffer {
  readonly registerAfterCommit: (effect: Effect.Effect<void>) => Effect.Effect<void>
}

/**
 * Fiber-local `Context.Reference` (zero `AsyncLocalStorage`, zero process globals!) allowing
 * `db.transaction` scopes to buffer `afterCommit: true` events & queued mail until commit.
 */
export const CurrentTransactionBuffer = Context.Reference<TransactionCommitBuffer | null>(
  "@openagentsinc/coalesce/server/CurrentTransactionBuffer",
  { defaultValue: () => null }
)

/**
 * Wraps a transactional Effect so buffered `afterCommit` callbacks execute ONLY when the
 * transaction succeeds (`"committed"`) and are discarded on failure/interruption (`"rolled_back"`).
 */
export function withTransactionCommitScope<A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    const callbacksRef = yield* Ref.make<ReadonlyArray<Effect.Effect<void>>>([])
    const buffer: TransactionCommitBuffer = {
      registerAfterCommit: (cb) =>
        Ref.update(callbacksRef, (prev) => {
          const next = prev.slice()
          next.push(cb)
          return next
        })
    }
    return yield* Effect.onExit(
      Effect.provideService(effect, CurrentTransactionBuffer, buffer),
      (exit) =>
        Effect.gen(function* () {
          if (Exit.isSuccess(exit)) {
            const callbacks = yield* Ref.getAndSet(callbacksRef, [])
            for (const cb of callbacks) {
              yield* cb
            }
          } else {
            yield* Ref.set(callbacksRef, [])
          }
        })
    )
  })
}

export interface DispatchedEventRecord {
  readonly event: string
  readonly payload: unknown
  readonly queued: boolean
}

export class EventValidationError extends Schema.TaggedError<EventValidationError>()(
  "EventValidationError",
  {
    event: Schema.String,
    message: Schema.String
  }
) {}

export interface EventsApi {
  readonly subscribe: (
    listener: AnyListenerDefinition
  ) => Effect.Effect<void>
  readonly dispatch: <S extends Schema.Constraint>(
    event: EventDefinition<S>,
    payload: S["Type"]
  ) => Effect.Effect<void, EventValidationError, S["DecodingServices"]>
  readonly registeredEvents: Effect.Effect<
    ReadonlyArray<{ readonly event: string; readonly listeners: ReadonlyArray<string> }>
  >
  readonly dispatchedHistory: Effect.Effect<ReadonlyArray<DispatchedEventRecord>>
}

export interface EventsLayerOptions {
  readonly listeners?: ReadonlyArray<AnyListenerDefinition> | undefined
  readonly enqueueListener?:
    | ((params: {
        readonly queue: string
        readonly listenerName: string
        readonly eventName: string
        readonly run: Effect.Effect<void>
      }) => Effect.Effect<void>)
    | undefined
}

export class Events extends Context.Service<Events, EventsApi>()(
  "@openagentsinc/coalesce/server/Events"
) {
  static readonly layer = (options: EventsLayerOptions = {}): Layer.Layer<Events> => {
    const registry = new Map<string, Array<AnyListenerDefinition>>()
    const history: Array<DispatchedEventRecord> = []

    const registerOneSync = (listener: AnyListenerDefinition) => {
      const existing = registry.get(listener.event.name) ?? []
      existing.push(listener)
      registry.set(listener.event.name, existing)
    }

    for (const initial of options.listeners ?? []) {
      registerOneSync(initial)
    }

    const runSingleListener = (
      listener: AnyListenerDefinition,
      decodedPayload: unknown
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const invoke = (listener.handle as (p: unknown) => Effect.Effect<void>)(decodedPayload)
        if (listener.queued && options.enqueueListener) {
          const queueName =
            typeof listener.queued === "object" && listener.queued.queue
              ? listener.queued.queue
              : "default"
          yield* options.enqueueListener({
            queue: queueName,
            listenerName: listener.name,
            eventName: listener.event.name,
            run: invoke
          })
        } else {
          yield* invoke
        }
      })

    return Layer.succeed(
      Events,
      Events.of({
        subscribe: (listener) =>
          Effect.sync(() => {
            registerOneSync(listener)
          }),

        dispatch: Effect.fn("Events.dispatch")(function* <S extends Schema.Constraint>(
          eventDef: EventDefinition<S>,
          payload: S["Type"]
        ) {
          const decodedRes = yield* Effect.result(
            Schema.decodeEffect(eventDef.schema)(payload as S["Encoded"])
          )
          if (Result.isFailure(decodedRes)) {
            return yield* new EventValidationError({
              event: eventDef.name,
              message: `Event payload failed schema validation for "${eventDef.name}".`
            })
          }
          const validPayload = decodedRes.success
          const listeners = (registry.get(eventDef.name) ?? []).slice()
          const txBuffer = yield* CurrentTransactionBuffer

          const recordAndEmit = (
            listenerList: ReadonlyArray<AnyListenerDefinition>,
            isDeferred: boolean
          ) =>
            Effect.gen(function* () {
              if (!isDeferred) {
                history.push({
                  event: eventDef.name,
                  payload: validPayload,
                  queued: listenerList.some((l) => Boolean(l.queued))
                })
                const telOpt = yield* Effect.serviceOption(Telemetry)
                if (Option.isSome(telOpt)) {
                  // Export ONLY `event` name — never event payload PII!
                  yield* telOpt.value.emit({
                    event: eventDef.name
                  })
                }
              }
              for (const listener of listenerList) {
                yield* runSingleListener(listener, validPayload)
              }
            })

          const immediate: Array<AnyListenerDefinition> = []
          const postCommit: Array<AnyListenerDefinition> = []
          for (const l of listeners) {
            if (txBuffer !== null && (l.afterCommit === true || Boolean(l.queued))) {
              postCommit.push(l)
            } else {
              immediate.push(l)
            }
          }

          if (txBuffer !== null && postCommit.length > 0 && immediate.length === 0) {
            yield* txBuffer.registerAfterCommit(recordAndEmit(postCommit, false))
            return
          }

          yield* recordAndEmit(immediate, false)
          if (txBuffer !== null && postCommit.length > 0) {
            yield* txBuffer.registerAfterCommit(recordAndEmit(postCommit, true))
          }
        }),

        registeredEvents: Effect.sync(() => {
          const list: Array<{ readonly event: string; readonly listeners: ReadonlyArray<string> }> = []
          for (const [ev, ls] of registry.entries()) {
            list.push({ event: ev, listeners: ls.map((l) => l.name) })
          }
          list.sort((a, b) => a.event.localeCompare(b.event))
          return list
        }),

        dispatchedHistory: Effect.sync(() => history.slice())
      })
    )
  }
}

// ---- Built-In Framework Lifecycle Events (`docs/authentication.md`, `docs/events.md`) ----

export const Authenticated = Event.define("auth.authenticated", {
  schema: Schema.Struct({
    userId: Schema.String,
    guard: Schema.String,
    remembered: Schema.optionalKey(Schema.Boolean)
  })
})

export const LoginFailed = Event.define("auth.login_failed", {
  schema: Schema.Struct({
    guard: Schema.String,
    reason: Schema.String
  })
})

export const Logout = Event.define("auth.logout", {
  schema: Schema.Struct({
    userId: Schema.String,
    allDevices: Schema.Boolean
  })
})

export const CurrentDeviceLogout = Event.define("auth.current_device_logout", {
  schema: Schema.Struct({
    userId: Schema.String,
    sessionId: Schema.String
  })
})

export const TokenAuthenticated = Event.define("auth.token_authenticated", {
  schema: Schema.Struct({
    userId: Schema.String,
    tokenId: Schema.String,
    guard: Schema.Literals(["pat", "oa3e"])
  })
})

export const JobProcessed = Event.define("queue.job_processed", {
  schema: Schema.Struct({
    job: Schema.String,
    queue: Schema.String,
    durationMs: Schema.Number
  })
})

export const JobFailed = Event.define("queue.job_failed", {
  schema: Schema.Struct({
    job: Schema.String,
    queue: Schema.String,
    attempt: Schema.Number
  })
})

export const BatchCompleted = Event.define("queue.batch_completed", {
  schema: Schema.Struct({
    batchId: Schema.String
  })
})

export const WorkflowCompleted = Event.define("workflow.completed", {
  schema: Schema.Struct({
    workflow: Schema.String,
    runId: Schema.String
  })
})

export const WorkflowFailed = Event.define("workflow.failed", {
  schema: Schema.Struct({
    workflow: Schema.String,
    runId: Schema.String
  })
})
