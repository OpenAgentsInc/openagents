/**
 * Non-blocking `async: true` hook execution registry (`AsyncHookRegistry`).
 *
 * Tracks in-flight background hooks with per-hook AbortControllers, collects
 * completed hook outputs into a bounded FIFO queue for next-turn context delivery,
 * and guarantees clean abort/teardown on `dispose()`.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type {
  HookBackendType,
  HookEventName,
  HookExecutionResult
} from "./schema.ts"

export const DEFAULT_MAX_PENDING_ASYNC_HOOK_RESULTS = 64
export const DEFAULT_ASYNC_HOOK_DISPOSE_TIMEOUT_MS = 1_500

export type AsyncHookStatus = "running" | "completed" | "failed" | "aborted"

export interface AsyncHookHandle {
  readonly id: string
  readonly hookName: string
  readonly event: HookEventName
  readonly backend: HookBackendType
  readonly startedAt: number
  readonly promise: Promise<AsyncHookCompletion>
  readonly abort: () => boolean
}

export interface AsyncHookSnapshot {
  readonly id: string
  readonly hookName: string
  readonly event: HookEventName
  readonly backend: HookBackendType
  readonly status: AsyncHookStatus
  readonly startedAt: number
  readonly finishedAt?: number | undefined
  readonly durationMs: number
}

export interface AsyncHookCompletion {
  readonly id: string
  readonly hookName: string
  readonly event: HookEventName
  readonly backend: HookBackendType
  readonly status: Exclude<AsyncHookStatus, "running">
  readonly startedAt: number
  readonly finishedAt: number
  readonly result: HookExecutionResult
}

export interface AsyncHookRegistryOptions {
  /** Maximum completed hook outputs retained in the pending next-turn queue (default 64). */
  readonly maxPendingResults?: number | undefined
  /** Optional observer invoked whenever an async hook settles. */
  readonly onComplete?: ((completion: AsyncHookCompletion) => void) | undefined
  /** Injectable wall-clock timestamp helper for deterministic tests. */
  readonly now?: (() => number) | undefined
}

export interface StartAsyncHookInput {
  readonly hookName: string
  readonly event: HookEventName
  readonly backend: HookBackendType
  readonly callerSignal?: AbortSignal | undefined
  readonly execute: (signal: AbortSignal) => Promise<HookExecutionResult>
}

export interface StartAsyncHookEffectInput {
  readonly hookName: string
  readonly event: HookEventName
  readonly backend: HookBackendType
  readonly callerSignal?: AbortSignal | undefined
  readonly executeEffect: (signal: AbortSignal) => Effect.Effect<HookExecutionResult>
}

interface InFlightRecord {
  readonly id: string
  readonly hookName: string
  readonly event: HookEventName
  readonly backend: HookBackendType
  readonly startedAt: number
  readonly controller: AbortController
  readonly promise: Promise<AsyncHookCompletion>
  aborted: boolean
}

/**
 * Format drained async hook completions into a compact next-turn attachment block
 * suitable for `<system-reminder>` / turn-start context injection.
 */
export function formatAsyncHookCompletionsAttachment(
  completions: ReadonlyArray<AsyncHookCompletion>
): string | undefined {
  const meaningful = completions.filter((c) => {
    if (c.status === "aborted") return false
    const r = c.result
    return (
      (r.additionalContext !== undefined && r.additionalContext.trim().length > 0) ||
      (r.reason !== undefined && r.reason.trim().length > 0) ||
      (r.error !== undefined && r.error.trim().length > 0) ||
      r.decision !== undefined
    )
  })
  if (meaningful.length === 0) return undefined

  const lines: Array<string> = [
    `<async-hook-results count="${meaningful.length}">`
  ]
  for (const item of meaningful) {
    const r = item.result
    const outcome = r.decision ?? (r.ok ? "ok" : "error")
    lines.push(
      `[hook:${item.hookName} event=${item.event} backend=${item.backend} outcome=${outcome} duration=${r.durationMs}ms]`
    )
    if (r.additionalContext && r.additionalContext.trim().length > 0) {
      lines.push(r.additionalContext.trim())
    }
    if (r.reason && r.reason.trim().length > 0) {
      lines.push(`Reason: ${r.reason.trim()}`)
    }
    if (!r.ok && r.error && r.error.trim().length > 0 && r.error.trim() !== r.reason?.trim()) {
      lines.push(`Error: ${r.error.trim()}`)
    }
  }
  lines.push("</async-hook-results>")
  return lines.join("\n")
}

export class AsyncHookRegistry {
  private readonly maxPendingResults: number
  private readonly onComplete: ((completion: AsyncHookCompletion) => void) | undefined
  private readonly getNow: () => number
  private readonly inFlight = new Map<string, InFlightRecord>()
  private readonly pendingCompletions: Array<AsyncHookCompletion> = []
  private seq = 0
  private disposed = false

  constructor(options: AsyncHookRegistryOptions = {}) {
    this.maxPendingResults = Math.max(
      1,
      Math.floor(options.maxPendingResults ?? DEFAULT_MAX_PENDING_ASYNC_HOOK_RESULTS)
    )
    this.onComplete = options.onComplete
    this.getNow = options.now ?? (() => Date.now())
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getInFlightCount(): number {
    return this.inFlight.size
  }

  getPendingCount(): number {
    return this.pendingCompletions.length
  }

  getInFlight(): ReadonlyArray<AsyncHookSnapshot> {
    const now = this.getNow()
    return [...this.inFlight.values()].map((rec) => ({
      id: rec.id,
      hookName: rec.hookName,
      event: rec.event,
      backend: rec.backend,
      status: rec.aborted ? "aborted" : "running",
      startedAt: rec.startedAt,
      durationMs: Math.max(0, now - rec.startedAt)
    }))
  }

  peekPending(): ReadonlyArray<AsyncHookCompletion> {
    return [...this.pendingCompletions]
  }

  /**
   * Launch an async hook without blocking the caller.
   * If the registry is already disposed, returns an immediately aborted handle without running `execute`.
   */
  start(input: StartAsyncHookInput): AsyncHookHandle {
    this.seq += 1
    const id = `async_hook_${this.seq}`
    const startedAt = this.getNow()

    if (this.disposed) {
      const completion: AsyncHookCompletion = {
        id,
        hookName: input.hookName,
        event: input.event,
        backend: input.backend,
        status: "aborted",
        startedAt,
        finishedAt: startedAt,
        result: {
          hookName: input.hookName,
          event: input.event,
          backend: input.backend,
          ok: false,
          durationMs: 0,
          error: "AsyncHookRegistry has been disposed.",
          async: true,
          asyncHandleId: id
        }
      }
      return {
        id,
        hookName: input.hookName,
        event: input.event,
        backend: input.backend,
        startedAt,
        promise: Promise.resolve(completion),
        abort: () => false
      }
    }

    const controller = new AbortController()
    const onCallerAbort = (): void => {
      if (!controller.signal.aborted) {
        controller.abort()
      }
    }
    if (input.callerSignal) {
      if (input.callerSignal.aborted) {
        controller.abort()
      } else {
        input.callerSignal.addEventListener("abort", onCallerAbort, { once: true })
      }
    }

    let record!: InFlightRecord
    const invokeExecute = (): Promise<HookExecutionResult> => {
      if (controller.signal.aborted) {
        return Promise.resolve({
          hookName: input.hookName,
          event: input.event,
          backend: input.backend,
          ok: false,
          durationMs: 0,
          error: `Async hook '${input.hookName}' aborted before start.`,
          async: true,
          asyncHandleId: id
        })
      }
      try {
        return Promise.resolve(input.execute(controller.signal))
      } catch (err) {
        return Promise.reject(err)
      }
    }

    const rawPromise = invokeExecute()

    const promise = rawPromise
      .then((rawResult): AsyncHookCompletion => {
        const finishedAt = this.getNow()
        const result: HookExecutionResult = {
          ...rawResult,
          async: true,
          asyncHandleId: id
        }
        const status: Exclude<AsyncHookStatus, "running"> =
          record.aborted || controller.signal.aborted
            ? "aborted"
            : result.ok
              ? "completed"
              : "failed"
        return {
          id,
          hookName: input.hookName,
          event: input.event,
          backend: input.backend,
          status,
          startedAt,
          finishedAt,
          result
        }
      })
      .catch((err): AsyncHookCompletion => {
        const finishedAt = this.getNow()
        const message = err instanceof Error ? err.message : String(err)
        const aborted = record.aborted || controller.signal.aborted
        const result: HookExecutionResult = {
          hookName: input.hookName,
          event: input.event,
          backend: input.backend,
          ok: false,
          durationMs: Math.max(0, finishedAt - startedAt),
          error: aborted ? `Async hook '${input.hookName}' aborted.` : message,
          async: true,
          asyncHandleId: id
        }
        return {
          id,
          hookName: input.hookName,
          event: input.event,
          backend: input.backend,
          status: aborted ? "aborted" : "failed",
          startedAt,
          finishedAt,
          result
        }
      })
      .then((completion) => {
        if (input.callerSignal) {
          input.callerSignal.removeEventListener("abort", onCallerAbort)
        }
        this.inFlight.delete(id)
        if (!this.disposed) {
          this.pendingCompletions.push(completion)
          if (this.pendingCompletions.length > this.maxPendingResults) {
            this.pendingCompletions.splice(
              0,
              this.pendingCompletions.length - this.maxPendingResults
            )
          }
          try {
            this.onComplete?.(completion)
          } catch {
            // Never let observer failure crash async hook teardown
          }
        }
        return completion
      })

    record = {
      id,
      hookName: input.hookName,
      event: input.event,
      backend: input.backend,
      startedAt,
      controller,
      promise,
      aborted: controller.signal.aborted
    }
    this.inFlight.set(id, record)

    return {
      id,
      hookName: input.hookName,
      event: input.event,
      backend: input.backend,
      startedAt,
      promise,
      abort: () => this.abort(id)
    }
  }

  startEffect(
    context: Context.Context<never>,
    input: StartAsyncHookEffectInput
  ): AsyncHookHandle {
    const runFork = Effect.runForkWith(context)
    return this.start({
      hookName: input.hookName,
      event: input.event,
      backend: input.backend,
      callerSignal: input.callerSignal,
      execute: (signal) =>
        new Promise<HookExecutionResult>((resolve, reject) => {
          const fiber = runFork(input.executeEffect(signal))
          fiber.addObserver((exit) => {
            if (Exit.isSuccess(exit)) {
              resolve(exit.value)
            } else {
              reject(new Error(`Async hook '${input.hookName}' failed`))
            }
          })
        })
    })
  }

  /**
   * Abort a single in-flight async hook by handle ID.
   */
  abort(handleId: string): boolean {
    const rec = this.inFlight.get(handleId)
    if (!rec) return false
    rec.aborted = true
    if (!rec.controller.signal.aborted) {
      rec.controller.abort()
    }
    return true
  }

  /**
   * Abort all currently running async hooks. Returns count of aborted hooks.
   */
  abortAll(): number {
    let count = 0
    for (const rec of this.inFlight.values()) {
      rec.aborted = true
      if (!rec.controller.signal.aborted) {
        rec.controller.abort()
      }
      count += 1
    }
    return count
  }

  /**
   * Drain all completed async hook outputs queued since the last drain.
   */
  drainCompleted(): ReadonlyArray<AsyncHookCompletion> {
    if (this.pendingCompletions.length === 0) return []
    return this.pendingCompletions.splice(0, this.pendingCompletions.length)
  }

  /**
   * Drain completed async hooks and format them as a next-turn context attachment block.
   */
  drainNextTurnAttachment(): string | undefined {
    const drained = this.drainCompleted()
    return formatAsyncHookCompletionsAttachment(drained)
  }

  /**
   * Wait for all currently in-flight async hooks to settle, bounded by `timeoutMs`.
   */
  async waitForAll(timeoutMs: number = 10_000): Promise<ReadonlyArray<AsyncHookCompletion>> {
    const active = [...this.inFlight.values()].map((r) => r.promise)
    if (active.length === 0) return []
    const bounded = Math.max(10, Math.floor(timeoutMs))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const settled = await Promise.race([
        Promise.all(active),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), bounded)
          timer.unref?.()
        })
      ])
      return settled ?? []
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /**
   * Abort all in-flight hooks, wait up to `timeoutMs` for clean settlement, and clear queued state.
   */
  async dispose(timeoutMs: number = DEFAULT_ASYNC_HOOK_DISPOSE_TIMEOUT_MS): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    const active = [...this.inFlight.values()].map((r) => r.promise)
    this.abortAll()
    if (active.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          Promise.allSettled(active),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.max(10, Math.floor(timeoutMs)))
            timer.unref?.()
          })
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }
    this.inFlight.clear()
    this.pendingCompletions.length = 0
  }
}
