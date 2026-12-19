/**
 * Layer 2/3 — Mid-stream overlapping `StreamingToolExecutor` (#14759).
 *
 * Accepts finalized tool calls mid-stream as `ToolCallReady` events arrive from the
 * LLM SSE parser, immediately dispatches contiguous concurrency-safe tools (capped at
 * `MAX_TOOL_CONCURRENCY`), enforces a strict serial barrier around mutating/unsafe or
 * approval-requiring tools, buffers `ChatTurnEvent`s and completed results for strict
 * deterministic model block arrival-order emission, and enforces a 3-level abort
 * hierarchy (`turnAbort -> batchAbort -> toolAbort`) with sibling failure isolation
 * and clean `discard()` draining on mid-stream SSE error / retry / fallback.
 */
import * as Effect from "effect/Effect"
import { makeToolCallId, type ToolCallId, type TurnId } from "../contracts/ids.ts"
import { ChatTurnEvent, type ChatToolCall } from "./provider.ts"
import { MAX_TOOL_CONCURRENCY } from "./toolOutputSpill.ts"

export type StreamingToolStatus = "queued" | "executing" | "completed" | "cancelled"

export interface StreamingToolMetadata {
  /** Whether this tool call can execute concurrently with adjacent concurrency-safe tools. */
  readonly concurrencySafe: boolean
  /**
   * When true, keep this tool queued at its exact arrival slot (still acting as a
   * serial barrier if `!concurrencySafe`) until `markStreamComplete()` is called.
   * Used by `ChatSession` so mutating, approval-requiring, or fork calls never run
   * speculatively before the LLM stream completes.
   */
  readonly deferUntilStreamComplete?: boolean | undefined
  /** Display summary attached to `ToolCallStart` / cancellation events. */
  readonly summary?: string | undefined
  /** Branded `ToolCallId` (defaults to `makeToolCallId(call.id)`). */
  readonly callId?: ToolCallId | undefined
  /** Optional `TurnId` attached to emitted `ChatTurnEvent`s. */
  readonly turnId?: TurnId | undefined
}

export interface StreamingToolExecutionInput {
  readonly call: ChatToolCall
  readonly index: number
  readonly metadata: StreamingToolMetadata
  /** Per-tool Level-3 `AbortSignal` linked to `batchAbort <- turnAbort`. */
  readonly signal: AbortSignal
  /** Append a `ChatTurnEvent` to this tool's arrival-ordered event buffer. */
  readonly emitEvent: (event: ChatTurnEvent) => void
  /** Append a `ToolCallProgress` event to this tool's arrival-ordered event buffer. */
  readonly emitProgress: (detail: string) => void
  /** Trigger Level-2 `batchAbort` (cancels pending tools and aborts in-flight siblings). */
  readonly abortBatch: (reason?: string) => void
  /** Cancel all pending/unstarted tools cleanly without aborting already-completed siblings. */
  readonly cancelPending: (reason?: string) => void
}

export interface StreamingToolExecutionOutcome<TResult> {
  readonly result: TResult
  readonly events?: ReadonlyArray<ChatTurnEvent> | undefined
}

export interface FinishedToolEntry<TResult> {
  readonly index: number
  readonly call: ChatToolCall
  readonly status: "completed" | "cancelled"
  readonly events: ReadonlyArray<ChatTurnEvent>
  readonly result: TResult
}

export interface StreamingToolExecutorOptions<TResult> {
  /** Maximum concurrent concurrency-safe tools in flight (default `MAX_TOOL_CONCURRENCY = 10`). */
  readonly maxConcurrency?: number | undefined
  /** Level-1 turn-level `AbortSignal` (`turnAbort -> batchAbort -> toolAbort`). */
  readonly turnSignal?: AbortSignal | undefined
  /** Execute a single tool call with its Level-3 `AbortSignal` and buffered event emitters. */
  readonly execute: (
    input: StreamingToolExecutionInput
  ) =>
    | Promise<StreamingToolExecutionOutcome<TResult>>
    | Effect.Effect<StreamingToolExecutionOutcome<TResult>>
  /** Build a deterministic result + events when a queued tool is cancelled before starting or throws. */
  readonly makeCancelledOutcome: (input: {
    readonly call: ChatToolCall
    readonly index: number
    readonly metadata: StreamingToolMetadata
    readonly reason: string
  }) => StreamingToolExecutionOutcome<TResult>
  /** Optional factory for the initial `ToolCallStart` event buffered for each slot. */
  readonly makeStartEvent?:
    | ((input: {
        readonly call: ChatToolCall
        readonly index: number
        readonly metadata: StreamingToolMetadata
      }) => ChatTurnEvent | undefined)
    | undefined
  /**
   * Optional pre-dispatch speculative gate: when returning `false`, keeps a concurrency-safe
   * tool queued until `markStreamComplete()` (e.g. so TTSR rules evaluate before dispatch).
   */
  readonly canDispatchSpeculatively?:
    | ((call: ChatToolCall, metadata: StreamingToolMetadata) => boolean)
    | undefined
}

interface InternalToolEntry<TResult> {
  readonly index: number
  readonly call: ChatToolCall
  readonly metadata: StreamingToolMetadata
  readonly callId: ToolCallId
  readonly toolAbortController: AbortController
  readonly bufferedEvents: Array<ChatTurnEvent>
  status: StreamingToolStatus
  result?: TResult | undefined
}

/**
 * Mid-stream overlapping tool executor with:
 * - Immediate dispatch of contiguous concurrency-safe tools up to `maxConcurrency`
 * - Strict serial barriers around `!concurrencySafe` tools
 * - Arrival-order buffering for `takeFinishedResults()` and `getRemainingResults()`
 * - 3-level abort hierarchy (`turnAbort -> batchAbort -> toolAbort`)
 * - Sibling non-cancellation on normal `ok: false` tool errors
 * - Clean `discard()` draining on mid-stream SSE failure / retry / fallback
 */
export class StreamingToolExecutor<TResult> {
  private readonly maxConcurrency: number
  private readonly turnSignal: AbortSignal | undefined
  private readonly batchAbortController: AbortController
  private readonly onTurnAbort: (() => void) | undefined
  private readonly executeFn: StreamingToolExecutorOptions<TResult>["execute"]
  private readonly makeCancelledOutcome: StreamingToolExecutorOptions<TResult>["makeCancelledOutcome"]
  private readonly makeStartEvent: StreamingToolExecutorOptions<TResult>["makeStartEvent"]
  private readonly canDispatchSpeculatively: StreamingToolExecutorOptions<TResult>["canDispatchSpeculatively"]

  private readonly entries: Array<InternalToolEntry<TResult>> = []
  private readonly entriesById = new Map<string, InternalToolEntry<TResult>>()
  private readonly inFlightPromises = new Set<Promise<void>>()
  private readonly waiters = new Set<() => void>()

  private nextEmitIndex = 0
  private activeInFlight = 0
  private peakConcurrency = 0
  private streamComplete = false
  private batchAborted = false
  private pendingCancelled = false
  private cancelReason = "aborted"
  private discarded = false
  private turnListenerDetached = false

  constructor(options: StreamingToolExecutorOptions<TResult>) {
    this.maxConcurrency = Math.max(
      1,
      Math.floor(options.maxConcurrency ?? MAX_TOOL_CONCURRENCY)
    )
    this.turnSignal = options.turnSignal
    this.batchAbortController = new AbortController()
    this.executeFn = options.execute
    this.makeCancelledOutcome = options.makeCancelledOutcome
    this.makeStartEvent = options.makeStartEvent
    this.canDispatchSpeculatively = options.canDispatchSpeculatively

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

  /** Number of tool calls registered in arrival order. */
  size(): number {
    return this.entries.length
  }

  /** Current number of tools actively executing. */
  inFlightCount(): number {
    return this.activeInFlight
  }

  /** Peak simultaneous executing concurrency observed by this executor. */
  maxObservedConcurrency(): number {
    return this.peakConcurrency
  }

  /** Whether `discard()` has been invoked on this executor. */
  isDiscarded(): boolean {
    return this.discarded
  }

  /** Whether Level-2 `batchAbort` (or Level-1 `turnAbort`) has fired. */
  isBatchAborted(): boolean {
    return this.batchAborted
  }

  /** Level-2 batch `AbortSignal`. */
  getBatchSignal(): AbortSignal {
    return this.batchAbortController.signal
  }

  /** Level-3 per-tool `AbortSignal` for a registered tool call ID. */
  getToolSignal(toolCallId: string): AbortSignal | undefined {
    return this.entriesById.get(toolCallId)?.toolAbortController.signal
  }

  /**
   * Register a finalized tool call mid-stream (or during reconciliation).
   * Idempotent by `call.id`: duplicate additions return `false` without re-running.
   */
  addTool(call: ChatToolCall, metadata: StreamingToolMetadata): boolean {
    if (this.entriesById.has(call.id)) {
      return false
    }
    const index = this.entries.length
    const callId =
      metadata.callId ??
      makeToolCallId(call.id.trim().length > 0 ? call.id : `call_${index}`)
    const entry: InternalToolEntry<TResult> = {
      index,
      call,
      metadata,
      callId,
      toolAbortController: new AbortController(),
      bufferedEvents: [],
      status: "queued"
    }
    if (this.makeStartEvent) {
      const startEv = this.makeStartEvent({ call, index, metadata })
      if (startEv !== undefined) {
        entry.bufferedEvents.push(startEv)
      }
    }
    this.entries.push(entry)
    this.entriesById.set(call.id, entry)
    this.processQueue()
    return true
  }

  /**
   * Idempotently add any remaining tool calls from `Done.toolCalls` that were not
   * already emitted early via `ToolCallReady`.
   */
  reconcile(
    calls: ReadonlyArray<ChatToolCall>,
    resolveMetadata: (call: ChatToolCall, index: number) => StreamingToolMetadata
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

  /**
   * Mark the upstream LLM stream complete so tools with `deferUntilStreamComplete: true`
   * (e.g. mutating, approval-requiring, or fork tools) may now be scheduled.
   */
  markStreamComplete(): void {
    if (this.streamComplete) return
    this.streamComplete = true
    this.processQueue()
    this.notifyWaiters()
  }

  /**
   * Synchronously drain all contiguous finished entries from the head of the queue
   * in strict model block arrival order. Never emits entry `k+1` before entry `k`.
   */
  takeFinishedResults(): ReadonlyArray<FinishedToolEntry<TResult>> {
    const out: Array<FinishedToolEntry<TResult>> = []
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
        events: entry.bufferedEvents,
        result: entry.result as TResult
      })
    }
    return out
  }

  /**
   * Asynchronously yield all remaining entries in strict deterministic model block
   * arrival order until every queued/executing entry has settled.
   */
  async *getRemainingResults(): AsyncGenerator<FinishedToolEntry<TResult>> {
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
        await this.waitForProgress()
      }
    } finally {
      this.detachTurnListener()
    }
  }

  /**
   * Level-2 abort: aborts `batchAbortController` (propagating to all active Level-3
   * tool `AbortController`s) and cancels all unstarted queued entries cleanly.
   */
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

  /**
   * Cancel all queued/unstarted entries cleanly (e.g. on user permission denial)
   * without aborting already-completed or currently-running healthy siblings.
   */
  cancelPending(reason = "cancelled"): void {
    if (!this.pendingCancelled) {
      this.pendingCancelled = true
      this.cancelReason = reason
    }
    this.processQueue()
    this.notifyWaiters()
  }

  /**
   * Level-3 abort: aborts ONLY a single tool call's `AbortController` without
   * cancelling siblings or tripping `batchAbort`.
   */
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

  /**
   * Abort all in-flight tool `AbortController`s, cancel all queued entries, and
   * await clean settlement of every in-flight execution promise (zero leaked
   * child processes or dangling promises on mid-stream SSE failure / retry / fallback).
   */
  async discard(reason = "stream_discarded"): Promise<void> {
    this.discarded = true
    this.abortBatch(reason)
    if (this.inFlightPromises.size > 0) {
      await Promise.allSettled([...this.inFlightPromises])
    }
    this.detachTurnListener()
    this.notifyWaiters()
  }

  private detachTurnListener(): void {
    if (this.turnListenerDetached) return
    this.turnListenerDetached = true
    if (this.turnSignal && this.onTurnAbort) {
      this.turnSignal.removeEventListener("abort", this.onTurnAbort)
    }
  }

  private notifyWaiters(): void {
    if (this.waiters.size === 0) return
    const current = [...this.waiters]
    this.waiters.clear()
    for (const wake of current) {
      wake()
    }
  }

  private waitForProgress(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.waiters.add(resolve)
    })
  }

  private cancelQueuedEntry(entry: InternalToolEntry<TResult>, reason: string): void {
    if (entry.status !== "queued") return
    if (!entry.toolAbortController.signal.aborted) {
      entry.toolAbortController.abort(reason)
    }
    const outcome = this.makeCancelledOutcome({
      call: entry.call,
      index: entry.index,
      metadata: entry.metadata,
      reason
    })
    if (outcome.events && outcome.events.length > 0) {
      entry.bufferedEvents.push(...outcome.events)
    }
    entry.result = outcome.result
    entry.status = "cancelled"
  }

  /**
   * Core scheduling loop enforcing:
   * 1. Contiguous concurrency-safe tools execute in parallel up to `maxConcurrency`.
   * 2. `!concurrencySafe` tools act as a strict serial barrier: wait for ALL prior
   *    tools to settle (`allPriorSettled`) and block ALL subsequent tools until done.
   * 3. Tools with `deferUntilStreamComplete` wait until `markStreamComplete()`.
   * 4. Aborted/cancelled queued tools settle immediately in arrival order.
   */
  private processQueue(): void {
    let allPriorSettled = true

    for (const entry of this.entries) {
      if (entry.status === "completed" || entry.status === "cancelled") {
        continue
      }

      if (entry.status === "executing") {
        allPriorSettled = false
        if (!entry.metadata.concurrencySafe) {
          // Exclusive serial barrier is active: nothing after it may start.
          break
        }
        continue
      }

      // entry.status === "queued"
      if (this.batchAborted || this.pendingCancelled || this.turnSignal?.aborted) {
        this.cancelQueuedEntry(entry, this.cancelReason)
        continue
      }

      if (!entry.metadata.concurrencySafe) {
        // Strict serial barrier: can only start once all prior entries have settled
        // (and stream is complete if deferred). Nothing after it may start either way.
        const deferBlocked =
          entry.metadata.deferUntilStreamComplete === true && !this.streamComplete
        if (allPriorSettled && !deferBlocked && this.activeInFlight === 0) {
          this.startEntry(entry)
        }
        break
      }

      // entry.metadata.concurrencySafe === true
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

  private startEntry(entry: InternalToolEntry<TResult>): void {
    entry.status = "executing"
    this.activeInFlight += 1
    if (this.activeInFlight > this.peakConcurrency) {
      this.peakConcurrency = this.activeInFlight
    }

    const onBatchAbort = (): void => {
      if (!entry.toolAbortController.signal.aborted) {
        entry.toolAbortController.abort(this.batchAbortController.signal.reason ?? this.cancelReason)
      }
    }
    if (this.batchAbortController.signal.aborted) {
      onBatchAbort()
    } else {
      this.batchAbortController.signal.addEventListener("abort", onBatchAbort, { once: true })
    }

    const emitEvent = (event: ChatTurnEvent): void => {
      entry.bufferedEvents.push(event)
    }
    const emitProgress = (detail: string): void => {
      entry.bufferedEvents.push(
        ChatTurnEvent.cases.ToolCallProgress.make({
          id: entry.callId,
          ...(entry.metadata.turnId !== undefined ? { turnId: entry.metadata.turnId } : {}),
          name: entry.call.name,
          detail
        })
      )
    }

    let runPromise: Promise<void> | undefined
    runPromise = (async () => {
      try {
        const maybeEffect = this.executeFn({
          call: entry.call,
          index: entry.index,
          metadata: entry.metadata,
          signal: entry.toolAbortController.signal,
          emitEvent,
          emitProgress,
          abortBatch: (reason) => this.abortBatch(reason),
          cancelPending: (reason) => this.cancelPending(reason)
        })
        const outcome = Effect.isEffect(maybeEffect)
          ? await Effect.runPromise(maybeEffect)
          : await maybeEffect
        if (outcome.events && outcome.events.length > 0) {
          entry.bufferedEvents.push(...outcome.events)
        }
        entry.result = outcome.result
        entry.status = "completed"
      } catch (err) {
        // Sibling failure isolation: an unexpected error in one tool NEVER aborts
        // `batchAbortController` or healthy sibling tools.
        const detail = err instanceof Error ? err.message : String(err)
        const fallbackOutcome = this.makeCancelledOutcome({
          call: entry.call,
          index: entry.index,
          metadata: entry.metadata,
          reason: detail
        })
        if (fallbackOutcome.events && fallbackOutcome.events.length > 0) {
          entry.bufferedEvents.push(...fallbackOutcome.events)
        }
        entry.result = fallbackOutcome.result
        entry.status = "completed"
      } finally {
        this.batchAbortController.signal.removeEventListener("abort", onBatchAbort)
        this.activeInFlight = Math.max(0, this.activeInFlight - 1)
        if (runPromise !== undefined) {
          this.inFlightPromises.delete(runPromise)
        }
        this.processQueue()
        this.notifyWaiters()
      }
    })()

    this.inFlightPromises.add(runPromise)
  }
}
