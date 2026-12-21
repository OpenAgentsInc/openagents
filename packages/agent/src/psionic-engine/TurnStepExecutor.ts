/**
 * Interruption-safe `TurnStepExecutor` for `PsionicEngine`.
 *
 * Wraps multi-step turn streaming and per-round tool batch execution inside
 * `Effect.uninterruptibleMask` with cooperative `makeCancel` `Deferred` gates
 * (`COOPERATIVE_STOP_TIMEOUT = "5 seconds"`), ensuring:
 * 1. Concurrent turns on the same session serialize cleanly via `SessionRunner.acquireTurnSlot`.
 * 2. Every mid-stream or post-stream tool fiber runs on the ambient Effect runtime/scheduler
 *    (`FiberSet.runtimePromise` + Effect `Latch` progress signaling — zero detached
 *    promise escapes!).
 * 3. On `Esc` / `AbortSignal` / `SessionRunner.interrupt` / `Fiber.interrupt`, active tools
 *    receive a cooperative cancellation grace window before `Fiber.interruptAll`, and the
 *    turn's uninterruptible finalizer commits completed rounds + synthetic interrupted
 *    `tool_result`s (`buildAbortedTurnHistoryCommit`) BEFORE releasing the session turn slot!
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/session/runner/step.ts:81-250,495-527`, MIT).
 * Pure local core — zero cloud, remote, or third-party provider imports.
 */
import { makeLocationNode, withoutParentSpan } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FiberSet from "effect/FiberSet"
import * as Latch from "effect/Latch"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { classifyEngineInterruptSource, type EngineInterruptSource } from "./HookRunnerService.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"
import {
  makeCancel,
  SessionRunner,
  SessionRunnerNode,
  type ActiveSessionTurnSlot,
  type CooperativeCancel
} from "./SessionRunner.ts"
import { ToolPipeline, ToolPipelineNode } from "./ToolPipeline.ts"

export const COOPERATIVE_STOP_TIMEOUT: Duration.Input = "5 seconds"

export interface RoundExecutorLike<TCall, TMeta, TResult, TEvent> {
  readonly size: () => number
  readonly addTool: (call: TCall, metadata: TMeta) => boolean
  readonly reconcile: (
    calls: ReadonlyArray<TCall>,
    resolveMetadata: (call: TCall, index: number) => TMeta
  ) => number
  readonly markStreamComplete: () => void
  readonly takeLiveEvents?: (() => ReadonlyArray<TEvent>) | undefined
  readonly takeFinishedResults: () => ReadonlyArray<{
    readonly events: ReadonlyArray<TEvent>
    readonly result: TResult
  }>
  readonly abortBatch: (reason?: string) => void
  readonly discard: (reason?: string) => Promise<void>
  readonly discardEffect?: ((reason?: string) => Effect.Effect<void>) | undefined
}

export interface SupervisedRoundToolRunner<TExecInput, TExecOutcome> {
  readonly invokeTool: (input: TExecInput) => Promise<TExecOutcome>
  readonly invokeToolEffect: (input: TExecInput) => Effect.Effect<TExecOutcome>
  readonly waitForProgress: Effect.Effect<void>
  readonly notifyProgress: () => void
  readonly stopAllTools: (userInitiated: boolean) => Effect.Effect<void>
}

export interface DrainRoundToolsInput<TCall, TMeta, TResult, TEvent> {
  readonly executor: RoundExecutorLike<TCall, TMeta, TResult, TEvent>
  readonly toolCalls: ReadonlyArray<TCall>
  readonly classify: (call: TCall, index: number) => TMeta
  readonly runner: Pick<
    SupervisedRoundToolRunner<never, unknown>,
    "waitForProgress" | "stopAllTools"
  >
  readonly alreadyEmittedCount?: number | undefined
  readonly userInterrupted: () => boolean
  readonly onEvent: (event: TEvent) => void
}

export interface RunSerializedTurnStreamInput<TEvent, TError> {
  readonly sessionId: string
  readonly signal?: AbortSignal | undefined
  readonly buildStream: (ctx: {
    readonly slot: ActiveSessionTurnSlot
    readonly combinedSignal: AbortSignal
  }) => Stream.Stream<TEvent, TError>
  readonly onTurnExit?:
    | ((info: {
        readonly exit: Exit.Exit<unknown, unknown>
        readonly interrupted: boolean
        readonly signalAborted: boolean
        readonly interruptReason?: string | undefined
        readonly interruptSource?: EngineInterruptSource | undefined
      }) => Effect.Effect<void>)
    | undefined
}

export interface TurnStepExecutorShape {
  readonly makeSupervisedRoundToolRunner: <TExecInput, TExecOutcome>(options: {
    readonly executeEffect: (
      input: TExecInput,
      cancel: CooperativeCancel
    ) => Effect.Effect<TExecOutcome>
    readonly cooperativeStopTimeout?: Duration.Input | undefined
  }) => Effect.Effect<SupervisedRoundToolRunner<TExecInput, TExecOutcome>, never, Scope.Scope>
  readonly drainRoundToolsMask: <TCall, TMeta, TResult, TEvent>(
    input: DrainRoundToolsInput<TCall, TMeta, TResult, TEvent>
  ) => Effect.Effect<ReadonlyArray<TResult>>
  readonly runSerializedTurnStream: <TEvent, TError>(
    input: RunSerializedTurnStreamInput<TEvent, TError>
  ) => Stream.Stream<TEvent, TError>
}

export class TurnStepExecutor extends Context.Service<TurnStepExecutor, TurnStepExecutorShape>()(
  "@openagentsinc/agent/psionic-engine/TurnStepExecutor"
) {}

export const makeTurnStepExecutor = Effect.fn("PsionicEngine.TurnStepExecutor.make")(function* () {
  const bus = yield* SessionEventBus
  const runner = yield* SessionRunner
  const _pipeline = yield* ToolPipeline
  void _pipeline

  const makeSupervisedRoundToolRunner = Effect.fn(
    "PsionicEngine.TurnStepExecutor.makeSupervisedRoundToolRunner"
  )(function* <TExecInput, TExecOutcome>(options: {
    readonly executeEffect: (
      input: TExecInput,
      cancel: CooperativeCancel
    ) => Effect.Effect<TExecOutcome>
    readonly cooperativeStopTimeout?: Duration.Input | undefined
  }) {
    const toolFiberSet = yield* FiberSet.make<TExecOutcome, unknown>()
    const runIntoSetPromise =
      yield* FiberSet.runtimePromise(toolFiberSet)<never>().pipe(withoutParentSpan)
    const forkIntoSet = yield* FiberSet.runtime(toolFiberSet)<never>().pipe(withoutParentSpan)
    const progressGate = yield* Latch.make(false)
    const activeRuns: Array<{
      readonly fiber: Fiber.Fiber<TExecOutcome, unknown>
      readonly cancel: CooperativeCancel
    }> = []
    const stopTimeout = options.cooperativeStopTimeout ?? COOPERATIVE_STOP_TIMEOUT

    const notifyProgress = (): void => {
      progressGate.openUnsafe()
    }

    const invokeToolEffect = (input: TExecInput): Effect.Effect<TExecOutcome> =>
      Effect.suspend(() => {
        const cancel = makeCancel()
        return Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const fiber = yield* Effect.sync(() =>
              forkIntoSet(restore(options.executeEffect(input, cancel)))
            )
            activeRuns.push({ fiber, cancel })
            return yield* Fiber.join(fiber)
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                notifyProgress()
                queueMicrotask(notifyProgress)
              })
            )
          )
        )
      })

    const invokeTool = (input: TExecInput): Promise<TExecOutcome> =>
      runIntoSetPromise(
        invokeToolEffect(input).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              queueMicrotask(() => {
                queueMicrotask(notifyProgress)
              })
            })
          )
        )
      )

    const waitForProgress: Effect.Effect<void> = Latch.await(progressGate).pipe(
      Effect.tap(() => progressGate.close)
    )

    const stopAllTools = Effect.fn("PsionicEngine.TurnStepExecutor.stopAllTools")(function* (
      userInitiated: boolean
    ) {
      if (activeRuns.length === 0) return
      const immediateInterrupt = activeRuns.flatMap((run) =>
        userInitiated && run.cancel.trigger() ? [] : [run.fiber]
      )
      if (immediateInterrupt.length > 0) {
        yield* Fiber.interruptAll(immediateInterrupt)
      }
      const allFibers = activeRuns.map((run) => run.fiber)
      const settledWithinGrace = yield* Fiber.awaitAll(allFibers).pipe(
        Effect.timeoutOption(stopTimeout)
      )
      if (Option.isNone(settledWithinGrace)) {
        yield* Fiber.interruptAll(allFibers)
      }
      notifyProgress()
    })

    return {
      invokeTool,
      invokeToolEffect,
      waitForProgress,
      notifyProgress,
      stopAllTools
    } satisfies SupervisedRoundToolRunner<TExecInput, TExecOutcome>
  })

  const drainRoundToolsMask = Effect.fn("PsionicEngine.TurnStepExecutor.drainRoundToolsMask")(
    function* <TCall, TMeta, TResult, TEvent>(
      input: DrainRoundToolsInput<TCall, TMeta, TResult, TEvent>
    ) {
      input.executor.reconcile(input.toolCalls, input.classify)
      input.executor.markStreamComplete()

      const collected: Array<TResult> = []
      const drainAvailable = (): void => {
        if (input.executor.takeLiveEvents) {
          for (const liveEv of input.executor.takeLiveEvents()) {
            input.onEvent(liveEv)
          }
        }
        for (const item of input.executor.takeFinishedResults()) {
          for (const ev of item.events) {
            input.onEvent(ev)
          }
          collected.push(item.result)
        }
      }

      const expectedRemaining = Math.max(
        0,
        input.executor.size() - (input.alreadyEmittedCount ?? 0)
      )

      const waitAllLoop: Effect.Effect<void> = Effect.gen(function* () {
        drainAvailable()
        while (collected.length < expectedRemaining) {
          drainAvailable()
          if (collected.length >= expectedRemaining) break
          yield* input.runner.waitForProgress
          drainAvailable()
        }
      })

      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const exit = yield* restore(waitAllLoop).pipe(Effect.exit)
          if (Exit.isFailure(exit)) {
            const isUser = input.userInterrupted()
            input.executor.abortBatch(isUser ? "turn_aborted" : "turn_interrupted")
            const discardEff = input.executor.discardEffect
              ? input.executor.discardEffect("turn_interrupted")
              : Effect.promise(() => input.executor.discard("turn_interrupted"))
            yield* discardEff.pipe(Effect.timeoutOption(COOPERATIVE_STOP_TIMEOUT))
            yield* input.runner.stopAllTools(isUser)
            drainAvailable()
            return yield* Effect.failCause(exit.cause)
          }
          drainAvailable()
          return collected
        })
      )
    }
  )

  const runSerializedTurnStream = <TEvent, TError>(
    input: RunSerializedTurnStreamInput<TEvent, TError>
  ): Stream.Stream<TEvent, TError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const streamScope = yield* Effect.scope
        const acquired = yield* runner.acquireTurnSlot(input.sessionId, input.signal)
        const combinedSignal = input.signal
          ? AbortSignal.any([input.signal, acquired.slot.abortController.signal])
          : acquired.slot.abortController.signal

        // Scope finalizers execute in LIFO order: register `acquired.release` BEFORE
        // `onTurnExit` (or run both sequentially in one uninterruptible finalizer) so
        // `buildAbortedTurnHistoryCommit` ALWAYS commits BEFORE the next queued turn
        // acquires the session's turn slot!
        yield* Scope.addFinalizerExit(streamScope, (exit) =>
          Effect.uninterruptible(
            Effect.gen(function* () {
              const wasInterrupted =
                Exit.hasInterrupts(exit) ||
                Boolean(combinedSignal.aborted) ||
                acquired.slot.getInterruptionReason() !== undefined
              if (wasInterrupted && !acquired.slot.abortController.signal.aborted) {
                acquired.slot.cancel.trigger()
                acquired.slot.abortController.abort("interrupted")
              }
              const slotReason = acquired.slot.getInterruptionReason()
              const rawReason =
                slotReason ??
                (input.signal?.aborted && input.signal.reason !== undefined
                  ? String(input.signal.reason)
                  : combinedSignal.aborted
                    ? String(combinedSignal.reason ?? "aborted")
                    : Exit.hasInterrupts(exit)
                      ? "interrupted"
                      : undefined)
              if (input.onTurnExit) {
                yield* input
                  .onTurnExit({
                    exit,
                    interrupted: wasInterrupted,
                    signalAborted: Boolean(combinedSignal.aborted),
                    ...(wasInterrupted && rawReason !== undefined
                      ? {
                          interruptReason: rawReason,
                          interruptSource: classifyEngineInterruptSource(rawReason)
                        }
                      : {})
                  })
                  .pipe(Effect.catchCause(() => Effect.void))
              }
              if (wasInterrupted) {
                yield* bus
                  .publish({
                    sessionId: input.sessionId,
                    kind: "turn.aborted",
                    payload: {
                      reason: acquired.slot.getInterruptionReason() ?? "interrupted"
                    }
                  })
                  .pipe(Effect.catchCause(() => Effect.void))
              }
            }).pipe(Effect.ensuring(acquired.release))
          )
        )

        return input.buildStream({
          slot: acquired.slot,
          combinedSignal
        })
      })
    )

  return TurnStepExecutor.of({
    makeSupervisedRoundToolRunner,
    drainRoundToolsMask,
    runSerializedTurnStream
  })
})

export const TurnStepExecutorLayer = Layer.effect(TurnStepExecutor, makeTurnStepExecutor())

export const TurnStepExecutorNode = makeLocationNode({
  service: TurnStepExecutor,
  layer: TurnStepExecutorLayer,
  deps: [SessionEventBusNode, SessionRunnerNode, ToolPipelineNode]
})
