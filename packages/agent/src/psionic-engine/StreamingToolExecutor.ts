/**
 * Mid-stream overlapping `StreamingToolExecutor` & Effect v4 `StreamingToolExecutorService`
 * for `PsionicEngine` (`#14899`).
 *
 * Separates immediate live telemetry (`pendingLiveEvents`: `ToolCallStart` on execution start
 * + live `ToolCallProgress` chunks/heartbeats) from arrival-ordered settled outcomes
 * (`resultEvents`: `ToolCallResult` inside `takeFinishedResults()`), ensuring long-running
 * `bash`, `agent`, and `workflow` calls stream live output and elapsed/timeout progress
 * immediately without waiting for command completion.
 *
 * Pure local core — zero cloud imports, zero interior `Effect.runPromise`, zero `new Promise`.
 */
import { makeLocationNode, withoutParentSpan } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FiberSet from "effect/FiberSet"
import * as Latch from "effect/Latch"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import {
  EngineTurnEvent,
  makeToolCallId,
  type EngineToolCall,
  type SubagentProgressPayload,
  type ToolCallId,
  type TurnId
} from "./contracts.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"

export const DEFAULT_MAX_TOOL_CONCURRENCY = 10

export type StreamingToolStatus = "queued" | "executing" | "completed" | "cancelled"

export interface StreamingToolMetadata {
  readonly concurrencySafe: boolean
  readonly deferUntilStreamComplete?: boolean | undefined
  readonly summary?: string | undefined
  readonly callId?: ToolCallId | undefined
  readonly turnId?: TurnId | undefined
}

export interface StreamingToolProgressPayload {
  readonly detail: string
  readonly chunk?: string | undefined
  readonly stream?: "stdout" | "stderr" | undefined
  readonly elapsedMs?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly totalBytes?: number | undefined
  readonly totalLines?: number | undefined
  readonly progressPercent?: number | undefined
  readonly subagent?: SubagentProgressPayload | undefined
}

export interface StreamingToolExecutionInput<
  TCall extends EngineToolCall = EngineToolCall,
  TEvent = EngineTurnEvent
> {
  readonly call: TCall
  readonly index: number
  readonly metadata: StreamingToolMetadata
  readonly signal: AbortSignal
  /** Append a settled result event to this tool's arrival-ordered `resultEvents` buffer. */
  readonly emitEvent: (event: TEvent) => void
  /** Emit an unbuffered live event (`ToolCallProgress` etc.) immediately via `takeLiveEvents()`. */
  readonly emitLiveEvent: (event: TEvent) => void
  /** Emit an unbuffered live `ToolCallProgress` update immediately via `takeLiveEvents()`. */
  readonly emitProgress: (progress: string | StreamingToolProgressPayload) => void
  readonly abortBatch: (reason?: string) => void
  readonly cancelPending: (reason?: string) => void
}

export interface StreamingToolExecutionOutcome<TResult, TEvent = EngineTurnEvent> {
  readonly result: TResult
  readonly events?: ReadonlyArray<TEvent> | undefined
}

export interface FinishedToolEntry<
  TResult,
  TCall extends EngineToolCall = EngineToolCall,
  TEvent = EngineTurnEvent
> {
  readonly index: number
  readonly call: TCall
  readonly status: "completed" | "cancelled"
  readonly events: ReadonlyArray<TEvent>
  readonly result: TResult
}

export type SupervisedEffectPromiseRunner = <A, E>(effect: Effect.Effect<A, E>) => Promise<A>

export interface StreamingToolExecutorOptions<
  TResult,
  TCall extends EngineToolCall = EngineToolCall,
  TEvent = EngineTurnEvent
> {
  readonly maxConcurrency?: number | undefined
  readonly turnSignal?: AbortSignal | undefined
  readonly runEffectPromise?: SupervisedEffectPromiseRunner | undefined
  readonly forkSupervisedEffect?: ((effect: Effect.Effect<void>) => void) | undefined
  /** Optional synchronous wakeup hook invoked whenever `pendingLiveEvents` receives an event. */
  readonly onLiveEvent?: ((event: TEvent) => void) | undefined
  /** Optional synchronous wakeup hook invoked whenever a tool entry settles or progress occurs. */
  readonly onProgress?: (() => void) | undefined
  /**
   * Optional pre-dispatch speculative gate: when returning `false`, keeps a concurrency-safe
   * tool queued until `markStreamComplete()` (e.g. so TTSR rules evaluate before dispatch).
   */
  readonly canDispatchSpeculatively?:
    | ((call: TCall, metadata: StreamingToolMetadata) => boolean)
    | undefined
  readonly execute: (
    input: StreamingToolExecutionInput<TCall, TEvent>
  ) =>
    | Promise<StreamingToolExecutionOutcome<TResult, TEvent>>
    | Effect.Effect<StreamingToolExecutionOutcome<TResult, TEvent>>
  readonly makeCancelledOutcome: (input: {
    readonly call: TCall
    readonly index: number
    readonly metadata: StreamingToolMetadata
    readonly reason: string
  }) => StreamingToolExecutionOutcome<TResult, TEvent>
  readonly makeStartEvent?:
    | ((input: {
        readonly call: TCall
        readonly index: number
        readonly metadata: StreamingToolMetadata
      }) => TEvent | undefined)
    | undefined
  readonly makeProgressEvent?:
    | ((
        input: {
          readonly callId: ToolCallId
          readonly turnId?: TurnId | undefined
          readonly name: string
        } & StreamingToolProgressPayload
      ) => TEvent)
    | undefined
}

interface InternalToolEntry<TResult, TCall extends EngineToolCall, TEvent> {
  readonly index: number
  readonly call: TCall
  readonly metadata: StreamingToolMetadata
  readonly callId: ToolCallId
  readonly toolAbortController: AbortController
  readonly resultEvents: Array<TEvent>
  startEmitted: boolean
  status: StreamingToolStatus
  result?: TResult | undefined
}

const standaloneRunner: SupervisedEffectPromiseRunner = <A, E>(
  effect: Effect.Effect<A, E>
): Promise<A> => {
  const emptyCtx = Context.empty()
  const scope = Scope.makeUnsafe()
  const runner = Effect.runSyncWith(emptyCtx)(
    FiberSet.makeRuntimePromise<never, A, E>().pipe(Scope.provide(scope))
  )
  return runner(effect).finally(() => {
    Effect.runForkWith(emptyCtx)(Scope.close(scope, Exit.void))
  })
}

export class StreamingToolExecutor<
  TResult,
  TCall extends EngineToolCall = EngineToolCall,
  TEvent = EngineTurnEvent
> {
  private readonly maxConcurrency: number
  private readonly turnSignal: AbortSignal | undefined
  private readonly batchAbortController: AbortController
  private readonly onTurnAbort: (() => void) | undefined
  private readonly runEffectPromise: SupervisedEffectPromiseRunner
  private readonly forkSupervisedEffect: ((effect: Effect.Effect<void>) => void) | undefined
  private readonly onLiveEvent: ((event: TEvent) => void) | undefined
  private readonly onProgress: (() => void) | undefined
  private readonly executeFn: StreamingToolExecutorOptions<TResult, TCall, TEvent>["execute"]
  private readonly makeCancelledOutcome: StreamingToolExecutorOptions<
    TResult,
    TCall,
    TEvent
  >["makeCancelledOutcome"]
  private readonly makeStartEvent: StreamingToolExecutorOptions<
    TResult,
    TCall,
    TEvent
  >["makeStartEvent"]
  private readonly makeProgressEvent: StreamingToolExecutorOptions<
    TResult,
    TCall,
    TEvent
  >["makeProgressEvent"]
  private readonly canDispatchSpeculatively: StreamingToolExecutorOptions<
    TResult,
    TCall,
    TEvent
  >["canDispatchSpeculatively"]

  private readonly entries: Array<InternalToolEntry<TResult, TCall, TEvent>> = []
  private readonly entriesById = new Map<string, InternalToolEntry<TResult, TCall, TEvent>>()
  private readonly pendingLiveEvents: Array<TEvent> = []
  private readonly inFlightPromises = new Set<Promise<void>>()
  private readonly progressLatch: Latch.Latch

  private nextEmitIndex = 0
  private activeInFlight = 0
  private peakConcurrency = 0
  private streamComplete = false
  private batchAborted = false
  private pendingCancelled = false
  private cancelReason = "aborted"
  private discarded = false
  private turnListenerDetached = false

  constructor(options: StreamingToolExecutorOptions<TResult, TCall, TEvent>) {
    this.maxConcurrency = Math.max(
      1,
      Math.floor(options.maxConcurrency ?? DEFAULT_MAX_TOOL_CONCURRENCY)
    )
    this.turnSignal = options.turnSignal
    this.batchAbortController = new AbortController()
    this.runEffectPromise = options.runEffectPromise ?? standaloneRunner
    this.forkSupervisedEffect = options.forkSupervisedEffect
    this.onLiveEvent = options.onLiveEvent
    this.onProgress = options.onProgress
    this.executeFn = options.execute
    this.makeCancelledOutcome = options.makeCancelledOutcome
    this.makeStartEvent = options.makeStartEvent
    this.makeProgressEvent = options.makeProgressEvent
    this.canDispatchSpeculatively = options.canDispatchSpeculatively
    this.progressLatch = Latch.makeUnsafe(false)

    if (this.turnSignal) {
      if (this.turnSignal.aborted) {
        this.batchAborted = true
        this.cancelReason = "turn_aborted"
        this.batchAbortController.abort(this.turnSignal.reason ?? "turn_aborted")
        this.turnListenerDetached = true
      } else {
        this.onTurnAbort = () => {
          this.abortBatch("turn_aborted")
        }
        this.turnSignal.addEventListener("abort", this.onTurnAbort, { once: true })
      }
    }
  }

  size(): number {
    return this.entries.length
  }

  inFlightCount(): number {
    return this.activeInFlight
  }

  maxObservedConcurrency(): number {
    return this.peakConcurrency
  }

  isDiscarded(): boolean {
    return this.discarded
  }

  isBatchAborted(): boolean {
    return this.batchAborted
  }

  getBatchSignal(): AbortSignal {
    return this.batchAbortController.signal
  }

  getToolSignal(toolCallId: string): AbortSignal | undefined {
    return this.entriesById.get(toolCallId)?.toolAbortController.signal
  }

  private pushLiveEvent(event: TEvent): void {
    this.pendingLiveEvents.push(event)
    this.notifyWaiters()
    try {
      this.onLiveEvent?.(event)
    } catch {
      // Never let observer throw disrupt tool scheduling
    }
  }

  private emitStartIfNeeded(entry: InternalToolEntry<TResult, TCall, TEvent>): void {
    if (entry.startEmitted) return
    entry.startEmitted = true
    if (this.makeStartEvent) {
      const startEv = this.makeStartEvent({
        call: entry.call,
        index: entry.index,
        metadata: entry.metadata
      })
      if (startEv !== undefined) {
        this.pushLiveEvent(startEv)
      }
    }
  }

  addTool(call: TCall, metadata: StreamingToolMetadata): boolean {
    if (this.entriesById.has(call.id)) {
      return false
    }
    const index = this.entries.length
    const callId =
      metadata.callId ?? makeToolCallId(call.id.trim().length > 0 ? call.id : `call_${index}`)
    const entry: InternalToolEntry<TResult, TCall, TEvent> = {
      index,
      call,
      metadata,
      callId,
      toolAbortController: new AbortController(),
      resultEvents: [],
      startEmitted: false,
      status: "queued"
    }
    this.entries.push(entry)
    this.entriesById.set(call.id, entry)
    this.processQueue()
    return true
  }

  reconcile(
    calls: ReadonlyArray<TCall>,
    resolveMetadata: (call: TCall, index: number) => StreamingToolMetadata
  ): number {
    let added = 0
    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i]!
      if (this.entriesById.has(call.id)) continue
      if (this.addTool(call, resolveMetadata(call, i))) {
        added += 1
      }
    }
    return added
  }

  markStreamComplete(): void {
    if (this.streamComplete) return
    this.streamComplete = true
    this.processQueue()
    this.notifyWaiters()
  }

  /**
   * Synchronously drain all unbuffered live events (`ToolCallStart`, `ToolCallProgress`)
   * without waiting for any in-flight tool to finish.
   */
  takeLiveEvents(): ReadonlyArray<TEvent> {
    if (this.pendingLiveEvents.length === 0) return []
    return this.pendingLiveEvents.splice(0, this.pendingLiveEvents.length)
  }

  /**
   * Synchronously drain all contiguous finished entries from the head of the queue
   * in strict model block arrival order. Never emits entry `k+1` before entry `k`.
   */
  takeFinishedResults(): ReadonlyArray<FinishedToolEntry<TResult, TCall, TEvent>> {
    const out: Array<FinishedToolEntry<TResult, TCall, TEvent>> = []
    while (this.nextEmitIndex < this.entries.length) {
      const entry = this.entries[this.nextEmitIndex]!
      if (entry.status !== "completed" && entry.status !== "cancelled") {
        break
      }
      this.nextEmitIndex += 1
      out.push({
        index: entry.index,
        call: entry.call,
        status: entry.status,
        events: entry.resultEvents,
        result: entry.result as TResult
      })
    }
    return out
  }

  drainRemainingEffect(): Effect.Effect<ReadonlyArray<FinishedToolEntry<TResult, TCall, TEvent>>> {
    const self = this
    return Effect.gen(function* () {
      self.markStreamComplete()
      const out: Array<FinishedToolEntry<TResult, TCall, TEvent>> = []
      while (self.nextEmitIndex < self.entries.length) {
        const ready = self.takeFinishedResults()
        if (ready.length > 0) {
          out.push(...ready)
          continue
        }
        yield* self.waitForProgressEffect()
      }
      return out
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          self.detachTurnListener()
        })
      )
    )
  }

  async *getRemainingResults(): AsyncGenerator<FinishedToolEntry<TResult, TCall, TEvent>> {
    this.markStreamComplete()
    try {
      while (this.nextEmitIndex < this.entries.length) {
        const ready = this.takeFinishedResults()
        if (ready.length > 0) {
          for (const item of ready) {
            yield item
          }
          continue
        }
        await this.runEffectPromise(this.waitForProgressEffect())
      }
    } finally {
      this.detachTurnListener()
    }
  }

  abortBatch(reason = "batch_aborted"): void {
    if (!this.batchAborted) {
      this.batchAborted = true
      this.pendingCancelled = true
      this.cancelReason = reason
      if (!this.batchAbortController.signal.aborted) {
        this.batchAbortController.abort(reason)
      }
    }
    this.processQueue()
    this.notifyWaiters()
  }

  cancelPending(reason = "cancelled"): void {
    if (!this.pendingCancelled) {
      this.pendingCancelled = true
      this.cancelReason = reason
    }
    this.processQueue()
    this.notifyWaiters()
  }

  abortTool(toolCallId: string, reason = "tool_aborted"): boolean {
    const entry = this.entriesById.get(toolCallId)
    if (!entry) return false
    if (entry.status === "queued") {
      this.cancelQueuedEntry(entry, reason)
      this.processQueue()
      this.notifyWaiters()
      return true
    }
    if (entry.status === "executing") {
      if (!entry.toolAbortController.signal.aborted) {
        entry.toolAbortController.abort(reason)
      }
      return true
    }
    return false
  }

  discardEffect(reason = "stream_discarded"): Effect.Effect<void> {
    const self = this
    return Effect.suspend(() => {
      self.discarded = true
      self.pendingLiveEvents.length = 0
      self.abortBatch(reason)
      if (self.inFlightPromises.size === 0 && self.activeInFlight === 0) {
        self.detachTurnListener()
        self.notifyWaiters()
        return Effect.void
      }
      return Effect.gen(function* () {
        if (self.inFlightPromises.size > 0) {
          yield* Effect.promise(() => self.discard(reason))
        }
        while (self.activeInFlight > 0) {
          yield* self.waitForProgressEffect()
        }
        self.pendingLiveEvents.length = 0
        self.detachTurnListener()
        self.notifyWaiters()
      })
    })
  }

  async discard(reason = "stream_discarded"): Promise<void> {
    this.discarded = true
    this.pendingLiveEvents.length = 0
    this.abortBatch(reason)
    if (this.inFlightPromises.size > 0) {
      await Promise.allSettled([...this.inFlightPromises])
    }
    this.pendingLiveEvents.length = 0
    this.detachTurnListener()
    this.notifyWaiters()
  }

  waitForProgressEffect(): Effect.Effect<void> {
    return this.progressLatch.await.pipe(Effect.tap(() => this.progressLatch.close))
  }

  private detachTurnListener(): void {
    if (this.turnListenerDetached) return
    this.turnListenerDetached = true
    if (this.turnSignal && this.onTurnAbort) {
      this.turnSignal.removeEventListener("abort", this.onTurnAbort)
    }
  }

  private notifyWaiters(): void {
    this.progressLatch.openUnsafe()
    try {
      this.onProgress?.()
    } catch {
      // Never let progress listener throw disrupt scheduling
    }
  }

  private cancelQueuedEntry(
    entry: InternalToolEntry<TResult, TCall, TEvent>,
    reason: string
  ): void {
    if (entry.status !== "queued") return
    if (!entry.toolAbortController.signal.aborted) {
      entry.toolAbortController.abort(reason)
    }
    this.emitStartIfNeeded(entry)
    const outcome = this.makeCancelledOutcome({
      call: entry.call,
      index: entry.index,
      metadata: entry.metadata,
      reason
    })
    if (outcome.events && outcome.events.length > 0) {
      entry.resultEvents.push(...outcome.events)
    }
    entry.result = outcome.result
    entry.status = "cancelled"
  }

  private processQueue(): void {
    let allPriorSettled = true

    for (const entry of this.entries) {
      if (entry.status === "completed" || entry.status === "cancelled") {
        continue
      }

      if (entry.status === "executing") {
        allPriorSettled = false
        if (!entry.metadata.concurrencySafe) {
          break
        }
        continue
      }

      if (this.batchAborted || this.pendingCancelled || this.turnSignal?.aborted) {
        this.cancelQueuedEntry(entry, this.cancelReason)
        continue
      }

      if (!entry.metadata.concurrencySafe) {
        const deferBlocked =
          entry.metadata.deferUntilStreamComplete === true && !this.streamComplete
        if (allPriorSettled && !deferBlocked && this.activeInFlight === 0) {
          this.startEntry(entry)
        }
        break
      }

      if (
        (entry.metadata.deferUntilStreamComplete === true ||
          (this.canDispatchSpeculatively !== undefined &&
            !this.canDispatchSpeculatively(entry.call, entry.metadata))) &&
        !this.streamComplete
      ) {
        allPriorSettled = false
        continue
      }

      if (this.activeInFlight >= this.maxConcurrency) {
        allPriorSettled = false
        break
      }

      this.startEntry(entry)
      allPriorSettled = false
    }
  }

  private startEntry(entry: InternalToolEntry<TResult, TCall, TEvent>): void {
    entry.status = "executing"
    this.activeInFlight += 1
    if (this.activeInFlight > this.peakConcurrency) {
      this.peakConcurrency = this.activeInFlight
    }

    this.emitStartIfNeeded(entry)

    const onBatchAbort = (): void => {
      if (!entry.toolAbortController.signal.aborted) {
        entry.toolAbortController.abort(
          this.batchAbortController.signal.reason ?? this.cancelReason
        )
      }
    }
    if (this.batchAbortController.signal.aborted) {
      onBatchAbort()
    } else {
      this.batchAbortController.signal.addEventListener("abort", onBatchAbort, { once: true })
    }

    const emitEvent = (event: TEvent): void => {
      entry.resultEvents.push(event)
    }
    const emitLiveEvent = (event: TEvent): void => {
      if (this.discarded) return
      this.pushLiveEvent(event)
    }
    const emitProgress = (progress: string | StreamingToolProgressPayload): void => {
      if (this.discarded) return
      const normalized: StreamingToolProgressPayload =
        typeof progress === "string" ? { detail: progress } : progress
      const progressEvent = this.makeProgressEvent
        ? this.makeProgressEvent({
            callId: entry.callId,
            ...(entry.metadata.turnId !== undefined ? { turnId: entry.metadata.turnId } : {}),
            name: entry.call.name,
            ...normalized
          })
        : (EngineTurnEvent.cases.ToolCallProgress.make({
            id: entry.callId,
            ...(entry.metadata.turnId !== undefined ? { turnId: entry.metadata.turnId } : {}),
            name: entry.call.name,
            detail: normalized.detail,
            ...(normalized.chunk !== undefined ? { chunk: normalized.chunk } : {}),
            ...(normalized.stream !== undefined ? { stream: normalized.stream } : {}),
            ...(normalized.elapsedMs !== undefined ? { elapsedMs: normalized.elapsedMs } : {}),
            ...(normalized.timeoutMs !== undefined ? { timeoutMs: normalized.timeoutMs } : {}),
            ...(normalized.totalBytes !== undefined ? { totalBytes: normalized.totalBytes } : {}),
            ...(normalized.totalLines !== undefined ? { totalLines: normalized.totalLines } : {}),
            ...(normalized.progressPercent !== undefined
              ? { progressPercent: normalized.progressPercent }
              : {}),
            ...(normalized.subagent !== undefined ? { subagent: normalized.subagent } : {})
          }) as unknown as TEvent)
      this.pushLiveEvent(progressEvent)
    }

    const callInput: StreamingToolExecutionInput<TCall, TEvent> = {
      call: entry.call,
      index: entry.index,
      metadata: entry.metadata,
      signal: entry.toolAbortController.signal,
      emitEvent,
      emitLiveEvent,
      emitProgress,
      abortBatch: (reason) => this.abortBatch(reason),
      cancelPending: (reason) => this.cancelPending(reason)
    }

    let maybeSyncResult:
      | Promise<StreamingToolExecutionOutcome<TResult, TEvent>>
      | Effect.Effect<StreamingToolExecutionOutcome<TResult, TEvent>>
      | undefined
    let syncThrew: unknown
    let didSyncThrow = false
    try {
      maybeSyncResult = this.executeFn(callInput)
    } catch (err) {
      didSyncThrow = true
      syncThrew = err
    }

    if (!didSyncThrow && Effect.isEffect(maybeSyncResult) && this.forkSupervisedEffect) {
      this.forkSupervisedEffect(
        maybeSyncResult.pipe(
          Effect.matchCause({
            onSuccess: (outcome) => {
              if (outcome.events && outcome.events.length > 0) {
                entry.resultEvents.push(...outcome.events)
              }
              entry.result = outcome.result
              entry.status = "completed"
            },
            onFailure: (cause) => {
              const fallbackOutcome = this.makeCancelledOutcome({
                call: entry.call,
                index: entry.index,
                metadata: entry.metadata,
                reason: String(cause)
              })
              if (fallbackOutcome.events && fallbackOutcome.events.length > 0) {
                entry.resultEvents.push(...fallbackOutcome.events)
              }
              entry.result = fallbackOutcome.result
              entry.status = "completed"
            }
          }),
          Effect.ensuring(
            Effect.sync(() => {
              this.batchAbortController.signal.removeEventListener("abort", onBatchAbort)
              this.activeInFlight = Math.max(0, this.activeInFlight - 1)
              this.processQueue()
              this.notifyWaiters()
            })
          )
        )
      )
      return
    }

    let taskPromise: Promise<void> | undefined
    taskPromise = (async () => {
      try {
        if (didSyncThrow) {
          throw syncThrew
        }
        const outcome = Effect.isEffect(maybeSyncResult)
          ? await this.runEffectPromise(maybeSyncResult)
          : await maybeSyncResult!
        if (outcome.events && outcome.events.length > 0) {
          entry.resultEvents.push(...outcome.events)
        }
        entry.result = outcome.result
        entry.status = "completed"
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        const fallbackOutcome = this.makeCancelledOutcome({
          call: entry.call,
          index: entry.index,
          metadata: entry.metadata,
          reason: detail
        })
        if (fallbackOutcome.events && fallbackOutcome.events.length > 0) {
          entry.resultEvents.push(...fallbackOutcome.events)
        }
        entry.result = fallbackOutcome.result
        entry.status = "completed"
      } finally {
        this.batchAbortController.signal.removeEventListener("abort", onBatchAbort)
        this.activeInFlight = Math.max(0, this.activeInFlight - 1)
        if (taskPromise !== undefined) {
          this.inFlightPromises.delete(taskPromise)
        }
        this.processQueue()
        this.notifyWaiters()
      }
    })()

    this.inFlightPromises.add(taskPromise)
  }
}

export interface StreamingToolExecutorServiceShape {
  readonly makeScoped: <
    TResult,
    TCall extends EngineToolCall = EngineToolCall,
    TEvent = EngineTurnEvent
  >(
    options: Omit<StreamingToolExecutorOptions<TResult, TCall, TEvent>, "runEffectPromise">
  ) => Effect.Effect<StreamingToolExecutor<TResult, TCall, TEvent>, never, Scope.Scope>
}

export class StreamingToolExecutorService extends Context.Service<
  StreamingToolExecutorService,
  StreamingToolExecutorServiceShape
>()("@openagentsinc/agent/psionic-engine/StreamingToolExecutorService") {}

export const makeStreamingToolExecutorService = Effect.fn(
  "PsionicEngine.StreamingToolExecutorService.make"
)(function* () {
  const _bus = yield* SessionEventBus
  void _bus

  const makeScoped = Effect.fn("PsionicEngine.StreamingToolExecutorService.makeScoped")(function* <
    TResult,
    TCall extends EngineToolCall = EngineToolCall,
    TEvent = EngineTurnEvent
  >(options: Omit<StreamingToolExecutorOptions<TResult, TCall, TEvent>, "runEffectPromise">) {
    const fiberSet = yield* FiberSet.make<unknown, unknown>()
    const runEffectPromise =
      yield* FiberSet.runtimePromise(fiberSet)<never>().pipe(withoutParentSpan)
    const forkIntoSet = yield* FiberSet.runtime(fiberSet)<never>().pipe(withoutParentSpan)
    const executor = new StreamingToolExecutor<TResult, TCall, TEvent>({
      ...options,
      runEffectPromise: <A, E>(eff: Effect.Effect<A, E>) => runEffectPromise(eff) as Promise<A>,
      forkSupervisedEffect: (eff) => {
        forkIntoSet(eff)
      }
    })
    yield* Effect.addFinalizer(() =>
      executor
        .discardEffect("scope_closed")
        .pipe(Effect.timeoutOption("1500 millis"), Effect.andThen(FiberSet.clear(fiberSet)))
    )
    return executor
  })

  return StreamingToolExecutorService.of({
    makeScoped
  })
})

export const StreamingToolExecutorLayer = Layer.effect(
  StreamingToolExecutorService,
  makeStreamingToolExecutorService()
)

export const StreamingToolExecutorNode = makeLocationNode({
  service: StreamingToolExecutorService,
  layer: StreamingToolExecutorLayer,
  deps: [SessionEventBusNode]
})
