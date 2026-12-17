/**
 * Context-bound single-boundary Effect fiber runner for TUI event & modal callbacks.
 *
 * Binds `Effect.runPromiseWith(context)` and `Effect.runForkWith(context)` once
 * from the CLI `Scope` / `Context` (`opencode/packages/cli/src/commands/handlers/default.ts:106-109`)
 * so every in-flight UI Effect fiber inherits ambient services, failures emit
 * structured error records instead of silent unhandled rejections, and
 * `disposeAll()` cleanly interrupts all active fibers on TUI shutdown.
 */
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"

export interface UiEffectErrorRecord {
  readonly label: string
  readonly message: string
  readonly causePretty: string
  readonly timestampMs: number
}

export interface UiEffectRunnerOptions<R = never> {
  readonly context?: Context.Context<R> | undefined
  readonly onError?: ((record: UiEffectErrorRecord) => void) | undefined
  readonly maxErrorHistory?: number | undefined
}

export interface UiEffectRunner<R = never> {
  /** Ambient Effect `Context` bound once when this runner was created. */
  readonly context: Context.Context<R>
  /**
   * Execute an `Effect` as a tracked fiber with the bound `Context` and resolve/reject a Promise.
   * Non-interrupt failures are recorded via `onError` and re-thrown to the caller.
   */
  run<A, E>(label: string, effect: Effect.Effect<A, E, R>): Promise<A>
  /**
   * Fork an `Effect` as a tracked background fiber with the bound `Context` without throwing into the caller.
   * Non-interrupt failures are captured and forwarded to `onError`.
   */
  runFireAndForget<A, E>(label: string, effect: Effect.Effect<A, E, R>): Fiber.Fiber<A, E> | undefined
  /** Number of currently active fibers tracked by this runner. */
  getActiveCount(): number
  /** Bounded structured error history recorded by this runner. */
  getErrorHistory(): ReadonlyArray<UiEffectErrorRecord>
  /** Whether `disposeAll()` has been called. */
  isDisposed(): boolean
  /** Interrupt all active tracked fibers and prevent new fibers from starting. */
  disposeAll(): Promise<void>
}

function formatErrorMessage(squashed: unknown): string {
  if (squashed instanceof Error) return squashed.message
  if (typeof squashed === "string") return squashed
  try {
    return JSON.stringify(squashed)
  } catch {
    return String(squashed)
  }
}

export function createUiEffectRunner<R = never>(
  options: UiEffectRunnerOptions<R> = {}
): UiEffectRunner<R> {
  const resolvedContext: Context.Context<R> =
    options.context ?? Context.makeUnsafe<R>(Context.empty().mapUnsafe)
  const runFork = Effect.runForkWith(resolvedContext)
  const runPromise = Effect.runPromiseWith(resolvedContext)
  const activeFibers = new Set<Fiber.Fiber<unknown, unknown>>()
  const errorHistory: Array<UiEffectErrorRecord> = []
  const maxErrorHistory = Math.max(1, Math.floor(options.maxErrorHistory ?? 50))
  let disposed = false
  let inflightDispose: Promise<void> | undefined

  const recordCause = <E>(label: string, cause: Cause.Cause<E>): void => {
    if (Cause.hasInterruptsOnly(cause)) return
    const squashed = Cause.squash(cause)
    const record: UiEffectErrorRecord = {
      label,
      message: formatErrorMessage(squashed),
      causePretty: Cause.pretty(cause),
      timestampMs: Date.now()
    }
    errorHistory.push(record)
    if (errorHistory.length > maxErrorHistory) {
      errorHistory.shift()
    }
    try {
      options.onError?.(record)
    } catch {
      // Never allow error reporter exceptions to break fiber cleanup
    }
  }

  return {
    context: resolvedContext,

    run<A, E>(label: string, effect: Effect.Effect<A, E, R>): Promise<A> {
      if (disposed) {
        return Promise.reject(new Error(`UiEffectRunner is disposed (${label})`))
      }
      return new Promise<A>((resolve, reject) => {
        const fiber = runFork(effect)
        activeFibers.add(fiber)
        fiber.addObserver((exit) => {
          activeFibers.delete(fiber)
          if (Exit.isSuccess(exit)) {
            resolve(exit.value)
            return
          }
          recordCause(label, exit.cause)
          const squashed = Cause.squash(exit.cause)
          reject(squashed instanceof Error ? squashed : new Error(formatErrorMessage(squashed)))
        })
      })
    },

    runFireAndForget<A, E>(
      label: string,
      effect: Effect.Effect<A, E, R>
    ): Fiber.Fiber<A, E> | undefined {
      if (disposed) return undefined
      const fiber = runFork(effect)
      activeFibers.add(fiber)
      fiber.addObserver((exit) => {
        activeFibers.delete(fiber)
        if (Exit.isFailure(exit)) {
          recordCause(label, exit.cause)
        }
      })
      return fiber
    },

    getActiveCount(): number {
      return activeFibers.size
    },

    getErrorHistory(): ReadonlyArray<UiEffectErrorRecord> {
      return [...errorHistory]
    },

    isDisposed(): boolean {
      return disposed
    },

    async disposeAll(): Promise<void> {
      disposed = true
      if (inflightDispose) {
        await inflightDispose
        return
      }
      if (activeFibers.size === 0) return
      const snapshot = Array.from(activeFibers)
      activeFibers.clear()
      inflightDispose = (async () => {
        try {
          await runPromise(Fiber.interruptAll(snapshot))
        } catch {
          // Best-effort interruption during TUI shutdown
        } finally {
          inflightDispose = undefined
        }
      })()
      await inflightDispose
    }
  }
}
