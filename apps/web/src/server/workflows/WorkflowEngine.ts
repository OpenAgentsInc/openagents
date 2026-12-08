/**
 * Durable Effect v4 `effect/workflow` `WorkflowEngine` implementation backed by
 * `WorkflowPersistence` (Convex Confect tables in production, serializable
 * durable backing store in tests and local dev).
 *
 * Persists every:
 * - Completed `Activity` exit (for exact step/agent memoization across restarts)
 * - Resolved `DurableDeferred` exit (for `ask()`, `wait()`, and `sleep()` durability)
 * - Scheduled `DurableClock` wake timestamp (survives crashes without resetting sleep duration)
 * - Terminal workflow `Result` (`Complete` / `Suspended`)
 */
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Option,
  Scope,
  Semaphore
} from "effect"
import { Workflow, WorkflowEngine } from "effect/workflow"
import type { WorkflowPersistenceApi } from "./WorkflowStore.ts"

export type SerializedJournalExit =
  | { readonly _tag: "Success"; readonly value: unknown }
  | { readonly _tag: "Failure"; readonly error: unknown }
  | { readonly _tag: "Die"; readonly defect: string }
  | { readonly _tag: "Interrupt" }

export const serializeExitForJournal = (
  exit: Exit.Exit<unknown, unknown>
): SerializedJournalExit => {
  if (Exit.isSuccess(exit)) {
    return { _tag: "Success", value: exit.value ?? null }
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    return { _tag: "Interrupt" }
  }
  const errOpt = Cause.findErrorOption(exit.cause)
  if (Option.isSome(errOpt)) {
    return { _tag: "Failure", error: errOpt.value }
  }
  const squashed = Cause.squash(exit.cause)
  return {
    _tag: "Die",
    defect: squashed instanceof Error ? squashed.message : String(squashed)
  }
}

export const deserializeExitFromJournal = (
  raw: unknown
): Exit.Exit<unknown, unknown> => {
  if (raw !== null && typeof raw === "object" && "_tag" in raw) {
    const rec = raw as SerializedJournalExit
    switch (rec._tag) {
      case "Success":
        return Exit.succeed(rec.value)
      case "Failure":
        return Exit.fail(rec.error)
      case "Die":
        return Exit.die(new Error(rec.defect))
      case "Interrupt":
        return Exit.interrupt()
    }
  }
  return Exit.succeed(raw ?? null)
}

type UpstreamWorkflowError = unknown

interface RegisteredWorkflowEntry {
  readonly workflow: Workflow.Any
  readonly execute: (
    payload: object,
    executionId: string
  ) => Effect.Effect<
    unknown,
    UpstreamWorkflowError,
    WorkflowEngine.WorkflowInstance | WorkflowEngine.WorkflowEngine
  >
  readonly scope: Scope.Scope
}

interface LiveExecutionState {
  readonly workflow: Workflow.Any
  readonly payload: object
  readonly execute: RegisteredWorkflowEntry["execute"]
  instance: WorkflowEngine.WorkflowInstance["Service"]
  interrupted: boolean
  interruptedUnsafe: boolean
  resumeRequested: "explicit" | "automatic" | undefined
  fiber: Fiber.Fiber<Workflow.Result<unknown, unknown>, never> | undefined
  done: Deferred.Deferred<void>
  scope: Scope.Closeable
  readonly parents: Set<string>
  lastResult: Workflow.Result<unknown, unknown> | undefined
}

const isUnwakeable = (
  result: Workflow.Result<unknown, unknown>,
  mode: "explicit" | "automatic"
): boolean => result._tag === "Complete" || (mode === "automatic" && result.failed === true)

export interface DurableWorkflowEngineHandle {
  readonly engine: WorkflowEngine.WorkflowEngine["Service"]
  readonly sweepDueClocks: () => Effect.Effect<number>
  readonly awaitSettled: (executionId: string) => Effect.Effect<Option.Option<Workflow.Result<unknown, unknown>>>
  readonly rehydrateAndResume: (
    workflow: Workflow.Any,
    executionId: string,
    payload: object
  ) => Effect.Effect<void>
}

export const makeDurableWorkflowEngine = (
  persistence: WorkflowPersistenceApi
): Effect.Effect<DurableWorkflowEngineHandle, never, Scope.Scope> =>
  Effect.gen(function*() {
    const engineScope = yield* Effect.scope
    const workflows = new Map<string, RegisteredWorkflowEntry>()
    const executions = new Map<string, LiveExecutionState>()
    const deferredState = WorkflowEngine.makeDeferredState()
    const runSetup = yield* Semaphore.make(1)
    const clocks = yield* FiberMap.make<string>()

    const persistActivityComplete = (
      executionId: string,
      activityKey: string,
      exit: Exit.Exit<unknown, unknown>
    ): Effect.Effect<void> =>
      persistence
        .mutateRun(executionId, (run) => ({
          ...run,
          journal: {
            ...run.journal,
            activities: {
              ...run.journal.activities,
              [activityKey]: {
                _tag: "Complete" as const,
                exit: serializeExitForJournal(exit)
              }
            }
          }
        }))
        .pipe(Effect.asVoid)

    const persistDeferredExit = (
      executionId: string,
      deferredName: string,
      exit: Exit.Exit<unknown, unknown>
    ): Effect.Effect<boolean> =>
      Effect.gen(function*() {
        let written = false
        yield* persistence.mutateRun(executionId, (run) => {
          if (Object.prototype.hasOwnProperty.call(run.journal.deferreds, deferredName)) {
            return run
          }
          written = true
          return {
            ...run,
            journal: {
              ...run.journal,
              deferreds: {
                ...run.journal.deferreds,
                [deferredName]: { exit: serializeExitForJournal(exit) }
              }
            }
          }
        })
        return written
      })

    const persistExecutionResult = (
      executionId: string,
      result: Workflow.Result<unknown, unknown>
    ): Effect.Effect<void> =>
      persistence
        .mutateRun(executionId, (run) => ({
          ...run,
          journal: {
            ...run.journal,
            executionResult:
              result._tag === "Complete"
                ? { _tag: "Complete" as const, exit: serializeExitForJournal(result.exit) }
                : {
                    _tag: "Suspended" as const,
                    ...(result.failed !== undefined ? { failed: result.failed } : {})
                  }
          }
        }))
        .pipe(Effect.asVoid)

    const schedulePersistedClockFiber = (
      workflowName: string,
      executionId: string,
      clockName: string,
      deferredName: string,
      wakeAtMs: number
    ): Effect.Effect<void> =>
      Effect.gen(function*() {
        const now = yield* Clock.currentTimeMillis
        const remainingMs = Math.max(0, wakeAtMs - now)
        const fire = Effect.gen(function*() {
          if (remainingMs > 0) {
            yield* Effect.sleep(Duration.millis(remainingMs))
          }
          yield* persistence.mutateRun(executionId, (run) => {
            const existing = run.journal.clocks[clockName]
            if (!existing) return run
            return {
              ...run,
              journal: {
                ...run.journal,
                clocks: {
                  ...run.journal.clocks,
                  [clockName]: { ...existing, fired: true }
                }
              }
            }
          })
          yield* encodedCompleteDeferred({
            workflowName,
            executionId,
            deferredName,
            exit: Exit.void
          })
        })
        yield* FiberMap.run(clocks, `${executionId}/${clockName}`, fire, {
          onlyIfMissing: true
        })
      })

    const resumeInternal = (
      executionId: string,
      mode: "explicit" | "automatic"
    ): Effect.Effect<void> =>
      runSetup.withPermits(1)(
        Effect.gen(function*() {
          const state = executions.get(executionId)
          if (!state) return
          const existingExit = state.fiber?.pollUnsafe()
          if (
            existingExit &&
            Exit.isSuccess(existingExit) &&
            isUnwakeable(existingExit.value, mode)
          ) {
            return
          } else if (state.fiber && !existingExit) {
            const requested = state.resumeRequested
            state.resumeRequested = mode === "explicit" ? mode : (requested ?? mode)
            if (requested === undefined) {
              yield* Fiber.await(state.fiber).pipe(
                Effect.flatMap(() => {
                  const nextMode = state.resumeRequested ?? "automatic"
                  state.resumeRequested = undefined
                  return resumeInternal(executionId, nextMode)
                }),
                Effect.forkIn(engineScope)
              )
            }
            return
          }

          const entry = workflows.get(state.workflow._tag)
          if (!entry) return

          if (state.scope.state._tag === "Closed") {
            state.scope = Scope.makeUnsafe()
          }
          const executionScope = state.scope
          state.instance.awaitedDeferreds.clear()
          const childScope = yield* Scope.fork(executionScope)
          const instance = WorkflowEngine.WorkflowInstance.initial(
            state.workflow,
            executionId,
            { scope: childScope }
          )
          state.instance = instance

          const fiber = yield* state
            .execute(state.payload, executionId)
            .pipe(
              Effect.onExit((exit) => {
                if (
                  !state.interrupted ||
                  (!state.interruptedUnsafe &&
                    !instance.suspended &&
                    !instance.abandoned &&
                    !(
                      Context.get(
                        instance.workflow.annotations,
                        Workflow.SuspendOnFailure
                      ) && Exit.isFailure(exit)
                    ))
                ) {
                  return Effect.void
                }
                instance.interrupted = true
                instance.suspended = false
                return Effect.withFiber((f) =>
                  Effect.interruptible(Fiber.interrupt(f))
                )
              }),
              (eff) => deferredState.trackRun(instance, eff),
              Workflow.intoResult,
              Effect.provideService(WorkflowEngine.WorkflowInstance, instance),
              Effect.provideService(WorkflowEngine.WorkflowEngine, engine),
              Effect.tap((result) =>
                Effect.gen(function*() {
                  state.lastResult = result
                  yield* persistExecutionResult(executionId, result)
                })
              ),
              Effect.onExit((exit) => {
                if (Exit.isSuccess(exit) && exit.value._tag === "Suspended") {
                  return Effect.void
                }
                const close = Scope.close(executionScope, Exit.void)
                if (Exit.isFailure(exit)) return close
                const wakeParents = (f: Fiber.Fiber<unknown, unknown>) =>
                  Fiber.await(f).pipe(
                    Effect.flatMap(() =>
                      Effect.forEach(
                        state.parents,
                        (parentId) =>
                          Effect.forkIn(
                            resumeInternal(parentId, "automatic"),
                            engineScope
                          ),
                        { discard: true }
                      )
                    ),
                    Effect.forkIn(engineScope)
                  )
                return close.pipe(
                  Effect.andThen(Deferred.succeed(state.done, void 0)),
                  Effect.ensuring(Effect.withFiber(wakeParents))
                )
              }),
              Effect.forkIn(entry.scope)
            )
          state.fiber = fiber
        })
      )

    const encodedCompleteDeferred = (options: {
      readonly workflowName: string
      readonly executionId: string
      readonly deferredName: string
      readonly exit: Exit.Exit<unknown, unknown>
    }): Effect.Effect<void> =>
      Effect.gen(function*() {
        const written = yield* persistDeferredExit(
          options.executionId,
          options.deferredName,
          options.exit
        )
        if (!written) return
        const wake = Effect.andThen(
          deferredState.deferredDone(options.executionId, options.deferredName),
          resumeInternal(options.executionId, "automatic")
        )
        const currentInstance = yield* Effect.serviceOption(
          WorkflowEngine.WorkflowInstance
        )
        if (
          Option.isSome(currentInstance) &&
          currentInstance.value.executionId === options.executionId
        ) {
          yield* wake.pipe(Effect.forkIn(engineScope), Effect.asVoid)
        } else {
          yield* wake
        }
      })

    const ensureExecutionState = (
      workflow: Workflow.Any,
      executionId: string,
      payload: object,
      parentId?: string | undefined
    ): Effect.Effect<{ readonly state: LiveExecutionState; readonly created: boolean }> =>
      Effect.gen(function*() {
        const entry = workflows.get(workflow._tag)
        if (!entry) {
          return yield* Effect.die(
            new Error(`Workflow "${workflow._tag}" is not registered in DurableWorkflowEngine.`)
          )
        }
        let state = executions.get(executionId)
        if (state) {
          if (parentId !== undefined) state.parents.add(parentId)
          return { state, created: false }
        }
        // Hydrate any persisted execution result from durable storage
        const stored = yield* persistence.getRun(executionId)
        let lastResult: Workflow.Result<unknown, unknown> | undefined
        if (stored?.journal.executionResult?._tag === "Complete") {
          lastResult = new Workflow.Complete({
            exit: deserializeExitFromJournal(stored.journal.executionResult.exit)
          })
        }
        const done = yield* Deferred.make<void>()
        const scope = yield* Scope.make()
        state = {
          workflow,
          payload,
          execute: entry.execute,
          instance: WorkflowEngine.WorkflowInstance.initial(workflow, executionId),
          interrupted: false,
          interruptedUnsafe: false,
          resumeRequested: undefined,
          fiber: undefined,
          done,
          scope,
          parents: new Set(parentId !== undefined ? [parentId] : []),
          lastResult
        }
        if (lastResult?._tag === "Complete") {
          yield* Deferred.succeed(state.done, void 0)
        }
        executions.set(executionId, state)
        return { state, created: true }
      })

    const engine = WorkflowEngine.makeUnsafe({
      register: (workflow, execute) =>
        Effect.gen(function*() {
          const scope = yield* Effect.scope
          workflows.set(workflow._tag, { workflow, execute, scope })
        }),

      execute: (workflow, options) =>
        Effect.gen(function*() {
          const parentId = options.detached ? undefined : options.parent?.executionId
          const { state, created } = yield* ensureExecutionState(
            workflow,
            options.executionId,
            options.payload,
            parentId
          )
          if (state.lastResult?._tag === "Complete") {
            return (options.discard ? undefined : state.lastResult) as never
          }
          if (created) {
            yield* resumeInternal(options.executionId, "explicit")
          }
          if (options.discard) {
            return undefined as never
          }
          const instance = state.instance
          const fiber = state.fiber
          if (!fiber) {
            return new Workflow.Suspended({}) as never
          }
          const exit = yield* Fiber.await(fiber)
          if (
            Exit.isFailure(exit) &&
            Cause.hasInterruptsOnly(exit.cause) &&
            instance.suspended
          ) {
            return new Workflow.Suspended({}) as never
          }
          return (yield* exit) as never
        }),

      awaitComplete: (_workflow, executionId) =>
        Effect.suspend(() => {
          const state = executions.get(executionId)
          return state ? Deferred.await(state.done) : Effect.never
        }),

      interrupt: (_workflow, executionId) =>
        Effect.gen(function*() {
          const state = executions.get(executionId)
          if (!state) return
          state.interrupted = true
          yield* resumeInternal(executionId, "explicit")
        }),

      interruptUnsafe: (_workflow, executionId) =>
        Effect.gen(function*() {
          const state = executions.get(executionId)
          if (!state) return
          state.interrupted = true
          state.interruptedUnsafe = true
          if (state.fiber) {
            yield* Fiber.interrupt(state.fiber)
          }
          yield* resumeInternal(executionId, "explicit")
        }),

      resume: (_workflow, executionId) => resumeInternal(executionId, "explicit"),

      activityExecute: (activity, attempt) =>
        Effect.gen(function*() {
          const instance = yield* WorkflowEngine.WorkflowInstance
          const activityKey = `${activity.name}/${attempt}`

          // 1. Replay memoized activity result directly from durable storage!
          const storedRun = yield* persistence.getRun(instance.executionId)
          const memoized = storedRun?.journal.activities[activityKey]
          if (memoized !== undefined && memoized._tag === "Complete") {
            return new Workflow.Complete({
              exit: deserializeExitFromJournal(memoized.exit)
            })
          }

          // 2. If execution has a pending interrupt, skip launching new activities.
          if (
            executions.get(instance.executionId)?.interrupted &&
            !instance.interrupted
          ) {
            return new Workflow.Suspended({})
          }

          // 3. Execute activity body and durably journal completed result.
          const activityInstance = WorkflowEngine.WorkflowInstance.initial(
            instance.workflow,
            instance.executionId,
            { awaitedDeferreds: instance.awaitedDeferreds }
          )
          activityInstance.interrupted = instance.interrupted

          const result = yield* activity.executeEncoded.pipe(
            Workflow.intoResult,
            Effect.provideService(WorkflowEngine.WorkflowInstance, activityInstance)
          )

          if (result._tag === "Complete") {
            // Do not memoize a Failed StepFailed error so manual `resume()` re-runs the failed step!
            const errOpt = Exit.isFailure(result.exit)
              ? Cause.findErrorOption(result.exit.cause)
              : Option.none()
            const isStepFailure =
              Option.isSome(errOpt) &&
              errOpt.value !== null &&
              typeof errOpt.value === "object" &&
              (errOpt.value as Record<string, unknown>)["_tag"] === "StepFailed"

            const isInterrupt =
              Exit.isFailure(result.exit) && Cause.hasInterruptsOnly(result.exit.cause)

            if (!isInterrupt && !isStepFailure) {
              yield* persistActivityComplete(
                instance.executionId,
                activityKey,
                result.exit
              )
            }
          }

          return result
        }),

      poll: (_workflow, executionId) =>
        Effect.gen(function*() {
          const state = executions.get(executionId)
          if (state?.lastResult !== undefined) {
            return Option.some(state.lastResult)
          }
          if (state?.fiber) {
            const exit = state.fiber.pollUnsafe()
            if (exit) {
              return Exit.isSuccess(exit)
                ? Option.some(exit.value)
                : yield* Effect.die(exit.cause)
            }
          }
          const stored = yield* persistence.getRun(executionId)
          if (!stored?.journal.executionResult) return Option.none()
          if (stored.journal.executionResult._tag === "Complete") {
            return Option.some(
              new Workflow.Complete({
                exit: deserializeExitFromJournal(stored.journal.executionResult.exit)
              })
            )
          }
          return Option.some(
            new Workflow.Suspended({
              ...(stored.journal.executionResult.failed !== undefined
                ? { failed: stored.journal.executionResult.failed }
                : {})
            })
          )
        }),

      deferredResult: (deferred) =>
        Effect.gen(function*() {
          const instance = yield* WorkflowEngine.WorkflowInstance
          const stored = yield* persistence.getRun(instance.executionId)
          const entry = stored?.journal.deferreds[deferred.name]
          if (!entry) return Option.none()
          return Option.some(deserializeExitFromJournal(entry.exit))
        }),

      deferredDone: (options) => encodedCompleteDeferred(options),

      scheduleClock: (workflow, options) =>
        Effect.gen(function*() {
          const now = yield* Clock.currentTimeMillis
          let wakeAtMs = now + Duration.toMillis(options.clock.duration)
          let alreadyFired = false

          yield* persistence.mutateRun(options.executionId, (run) => {
            const existing = run.journal.clocks[options.clock.name]
            if (existing !== undefined) {
              wakeAtMs = existing.wakeAtMs
              alreadyFired = existing.fired
              return run
            }
            return {
              ...run,
              journal: {
                ...run.journal,
                clocks: {
                  ...run.journal.clocks,
                  [options.clock.name]: {
                    name: options.clock.name,
                    deferredName: options.clock.deferred.name,
                    wakeAtMs,
                    fired: false
                  }
                }
              }
            }
          })

          if (!alreadyFired) {
            yield* schedulePersistedClockFiber(
              workflow._tag,
              options.executionId,
              options.clock.name,
              options.clock.deferred.name,
              wakeAtMs
            )
          }
        })
    })

    const sweepDueClocks = (): Effect.Effect<number> =>
      Effect.gen(function*() {
        const now = yield* Clock.currentTimeMillis
        const allRuns = yield* persistence.listAllRuns()
        let firedCount = 0
        for (const run of allRuns) {
          for (const clockEntry of Object.values(run.journal.clocks)) {
            if (!clockEntry.fired && clockEntry.wakeAtMs <= now) {
              firedCount += 1
              yield* persistence.mutateRun(run.runId, (curr) => ({
                ...curr,
                journal: {
                  ...curr.journal,
                  clocks: {
                    ...curr.journal.clocks,
                    [clockEntry.name]: { ...clockEntry, fired: true }
                  }
                }
              }))
              yield* encodedCompleteDeferred({
                workflowName: `${run.workflowName}@v${run.workflowVersion}`,
                executionId: run.runId,
                deferredName: clockEntry.deferredName,
                exit: Exit.void
              })
            }
          }
        }
        return firedCount
      })

    const awaitSettled = (
      executionId: string
    ): Effect.Effect<Option.Option<Workflow.Result<unknown, unknown>>> =>
      Effect.gen(function*() {
        while (true) {
          const state = executions.get(executionId)
          if (!state) return Option.none()
          const fiber = state.fiber
          if (!fiber) {
            return Option.fromNullishOr(state.lastResult)
          }
          const exit = yield* Fiber.await(fiber)
          // If another resume was queued while this fiber was finishing, yield and wait for it
          if (state.resumeRequested !== undefined || state.fiber !== fiber) {
            yield* Effect.yieldNow
            continue
          }
          return Exit.isSuccess(exit) ? Option.some(exit.value) : Option.none()
        }
      })

    const rehydrateAndResume = (
      workflow: Workflow.Any,
      executionId: string,
      payload: object
    ): Effect.Effect<void> =>
      Effect.gen(function*() {
        const { state } = yield* ensureExecutionState(workflow, executionId, payload)
        if (state.lastResult?._tag === "Complete") return
        // Re-arm any unfired persisted clocks first!
        const stored = yield* persistence.getRun(executionId)
        if (stored !== null) {
          for (const clockEntry of Object.values(stored.journal.clocks)) {
            if (!clockEntry.fired) {
              yield* schedulePersistedClockFiber(
                workflow._tag,
                executionId,
                clockEntry.name,
                clockEntry.deferredName,
                clockEntry.wakeAtMs
              )
            }
          }
        }
        yield* resumeInternal(executionId, "explicit")
      })

    return {
      engine,
      sweepDueClocks,
      awaitSettled,
      rehydrateAndResume
    }
  })
