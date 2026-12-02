/**
 * Author-facing durable workflow primitives built on Effect v4 (`effect/workflow`)
 * for OpenAgents' multi-provider cloud control plane:
 *
 * - `defineWorkflow` (versioned workflow definitions with payload/returns schemas,
 *   concurrency caps, triggers, asks metadata, and `onEnd` cleanup)
 * - `step` / `step.try` (memoized via `effect/workflow` `Activity`)
 * - `agent` / `agent.try` (per-step `providerAccountId`, `provider`, `model`,
 *   `effort`, `executionTarget`, `worktree`, and typed `Schema` `returns` with
 *   up to 2 automatic correction prompts on the same thread)
 * - `ask` (human approval gate via `DurableDeferred`, surfaced in Projects v2)
 * - `wait` / `signal` / `signalAll` (direct + buffered channel signaling)
 * - `sleep` (durable `DurableClock.sleep` across restarts)
 * - `within` (concurrency pools with FIFO queuing, `limit: 1` lock semantics,
 *   mixed-limit fairness, priority re-acquisition on resume, and re-entry guard)
 * - `store` (transactional project-scoped KV store: `entry`, `entries`, `transaction`)
 * - `title`, `tags`, `subject`, `stop`, `skip`, `invoke`
 */
import { randomUUID } from "node:crypto"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Option,
  Result,
  Schedule,
  Schema
} from "effect"
import { Activity, DurableClock, DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow"
import { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import type { FireLoopVerdict } from "@openagentsinc/shared/hybrid-offload.ts"
import type {
  WorkflowAskChoice,
  WorkflowAskLink,
  WorkflowEffortLevel,
  WorkflowExecutionTarget,
  WorkflowProviderKind,
  WorkflowQuestionView,
  WorkflowRunSubject,
  WorkflowStepView,
  WorkflowTriggerConfig,
  WorkflowWorktreeSpec
} from "@openagentsinc/shared/workflows.ts"
import type { FireLoopMonitorApi } from "../FireLoopMonitor.ts"
import {
  inferProviderFromModel,
  type WorkflowAgentRunnerApi
} from "./WorkflowAgentBridge.ts"
import type { WorkflowPersistenceApi } from "./WorkflowStore.ts"

// ---- Typed Workflow Errors ----

export class StepFailed extends Schema.TaggedError<StepFailed>()("StepFailed", {
  step: Schema.String,
  reason: Schema.String
}) {
  override get message(): string {
    return `${this.step}: ${this.reason}`
  }
}

export class WorkflowStop extends Schema.TaggedError<WorkflowStop>()("WorkflowStop", {
  reason: Schema.String,
  skipped: Schema.optional(Schema.Boolean)
}) {
  override get message(): string {
    return this.reason
  }
}

export class StoreValueError extends Schema.TaggedError<StoreValueError>()(
  "StoreValueError",
  {
    key: Schema.String,
    problem: Schema.String
  }
) {
  override get message(): string {
    return `Stored KV value at "${this.key}" failed schema validation: ${this.problem}`
  }
}

export const errorToLine = (err: unknown): string => {
  if (typeof err === "string") return err.slice(0, 600)
  if (err instanceof Error) return err.message.slice(0, 600)
  if (err !== null && typeof err === "object") {
    const rec = err as Record<string, unknown>
    if (typeof rec["message"] === "string" && rec["message"].length > 0) {
      return rec["message"].slice(0, 600)
    }
    if (typeof rec["reason"] === "string" && rec["reason"].length > 0) {
      return rec["reason"].slice(0, 600)
    }
  }
  return String(err).slice(0, 600)
}

// ---- Concurrency Pool Manager (`within` & workflow `concurrency`) ----

interface PoolHolder {
  readonly holderId: string
  readonly runId: string
  readonly stepName: string
  readonly limit: number
}

interface PoolWaiter {
  readonly holderId: string
  readonly runId: string
  readonly stepName: string
  readonly limit: number
  readonly priority: boolean
  readonly deferred: Deferred.Deferred<void>
}

interface PoolState {
  readonly holders: Map<string, PoolHolder>
  readonly queue: Array<PoolWaiter>
}

export class ConcurrencyPoolManager {
  private readonly pools = new Map<string, PoolState>()

  private getPool(name: string): PoolState {
    let state = this.pools.get(name)
    if (!state) {
      state = { holders: new Map(), queue: [] }
      this.pools.set(name, state)
    }
    return state
  }

  private canAdmit(state: PoolState, limit: number): boolean {
    const active = state.holders.size
    if (active >= limit) return false
    for (const h of state.holders.values()) {
      if (active >= h.limit) return false
    }
    return true
  }

  private drainPool(poolName: string): Effect.Effect<void> {
    return Effect.suspend(() => {
      const state = this.pools.get(poolName)
      if (!state) return Effect.void
      const granted: Array<PoolWaiter> = []
      while (state.queue.length > 0) {
        const next = state.queue[0]!
        if (!this.canAdmit(state, next.limit)) break
        state.queue.shift()
        state.holders.set(next.holderId, {
          holderId: next.holderId,
          runId: next.runId,
          stepName: next.stepName,
          limit: next.limit
        })
        granted.push(next)
      }
      if (granted.length === 0) return Effect.void
      return Effect.forEach(
        granted,
        (w) => Deferred.succeed(w.deferred, void 0).pipe(Effect.asVoid),
        { discard: true }
      )
    })
  }

  readonly acquire = (input: {
    readonly pool: string
    readonly limit: number
    readonly runId: string
    readonly stepName: string
    readonly priority?: boolean | undefined
  }): Effect.Effect<{ readonly holderId: string; readonly queuedAhead: number }> => {
    const self = this
    return Effect.gen(function*() {
      const limit = Math.max(1, Math.floor(input.limit))
      const holderId = `${input.runId}::${input.stepName}::${randomUUID().slice(0, 8)}`
      const state = self.getPool(input.pool)

      const hasAhead = input.priority ? false : state.queue.length > 0
      if (!hasAhead && self.canAdmit(state, limit)) {
        state.holders.set(holderId, {
          holderId,
          runId: input.runId,
          stepName: input.stepName,
          limit
        })
        return { holderId, queuedAhead: 0 }
      }

      const deferred = yield* Deferred.make<void>()
      const waiter: PoolWaiter = {
        holderId,
        runId: input.runId,
        stepName: input.stepName,
        limit,
        priority: input.priority === true,
        deferred
      }
      let queuedAhead: number
      if (waiter.priority) {
        // Resumed runs go ahead of normal FIFO waiters, after other priority waiters
        const idx = state.queue.findIndex((w) => !w.priority)
        if (idx === -1) {
          queuedAhead = state.queue.length
          state.queue.push(waiter)
        } else {
          queuedAhead = idx
          state.queue.splice(idx, 0, waiter)
        }
      } else {
        queuedAhead = state.queue.length
        state.queue.push(waiter)
      }

      yield* self.drainPool(input.pool)
      yield* Deferred.await(deferred).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            const idx = state.queue.indexOf(waiter)
            if (idx >= 0) state.queue.splice(idx, 1)
            state.holders.delete(holderId)
          }).pipe(Effect.andThen(self.drainPool(input.pool)))
        )
      )
      return { holderId, queuedAhead }
    })
  }

  readonly release = (pool: string, holderId: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      const state = this.pools.get(pool)
      if (!state) return Effect.void
      state.holders.delete(holderId)
      return this.drainPool(pool)
    })

  readonly releaseAllForRun = (runId: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      const affected: Array<string> = []
      for (const [poolName, state] of this.pools.entries()) {
        let changed = false
        for (const [holderId, holder] of state.holders.entries()) {
          if (holder.runId === runId) {
            state.holders.delete(holderId)
            changed = true
          }
        }
        for (let i = state.queue.length - 1; i >= 0; i -= 1) {
          if (state.queue[i]!.runId === runId) {
            state.queue.splice(i, 1)
            changed = true
          }
        }
        if (changed) affected.push(poolName)
      }
      return Effect.forEach(affected, (name) => this.drainPool(name), { discard: true })
    })

  readonly snapshotPool = (
    pool: string
  ): { readonly active: number; readonly queued: number } => {
    const state = this.pools.get(pool)
    return {
      active: state?.holders.size ?? 0,
      queued: state?.queue.length ?? 0
    }
  }
}

// ---- Workflow Signal Broker ----

export type SignalAddress =
  | { readonly runId: string; readonly wait: string }
  | { readonly workflow: string; readonly channel: string }

export interface WorkflowSignalBrokerApi {
  readonly send: (
    projectId: string,
    address: SignalAddress,
    value: unknown,
    options?: { readonly id?: string | undefined; readonly ttlMs?: number | undefined }
  ) => Effect.Effect<"delivered" | "buffered">
  readonly sendAll: (
    projectId: string,
    address: { readonly channel: string; readonly workflow?: string | undefined },
    value: unknown
  ) => Effect.Effect<number>
  readonly registerOpenWait: (wait: {
    readonly projectId: string
    readonly runId: string
    readonly workflowName: string
    readonly waitName: string
    readonly channel?: string | undefined
    readonly deferredName: string
  }) => Effect.Effect<void>
  readonly unregisterOpenWait: (runId: string, waitName: string) => Effect.Effect<void>
}

// ---- Step Context & Run Context ----

export interface StepKvApi {
  readonly get: (key: string) => Effect.Effect<string | undefined>
  readonly set: (key: string, valueJson: string) => Effect.Effect<void>
  readonly delete: (key: string) => Effect.Effect<void>
  readonly list: (
    prefix: string
  ) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly valueJson: string }>>
  readonly transaction: <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, Exclude<R, StepContext>>
}

export interface StepContextApi {
  readonly projectId: string
  readonly runId: string
  readonly stepName: string
  readonly persistence: WorkflowPersistenceApi
  readonly kv: {
    readonly get: (key: string) => Effect.Effect<string | undefined>
    readonly set: (key: string, valueJson: string) => Effect.Effect<void>
    readonly delete: (key: string) => Effect.Effect<void>
    readonly list: (
      prefix: string
    ) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly valueJson: string }>>
    readonly transaction: <A, E, R>(
      effect: Effect.Effect<A, E, R>
    ) => Effect.Effect<A, E, R>
  }
  readonly signal: (
    address: SignalAddress,
    value: unknown,
    options?: { readonly id?: string | undefined; readonly ttl?: Duration.Input | undefined }
  ) => Effect.Effect<"delivered" | "buffered">
  readonly signalAll: (
    address: { readonly channel: string; readonly workflow?: string | undefined },
    value: unknown
  ) => Effect.Effect<number>
}

export class StepContext extends Context.Service<
  StepContext,
  StepContextApi
>()("openagents/workflows/StepContext") {}

export interface WorkflowRunContextApi {
  readonly runId: string
  readonly workflowId: string
  readonly workflowName: string
  readonly workflowVersion: number
  readonly projectId: string
  readonly accountId: string
  readonly asksLabels: Readonly<Record<string, string>>
  readonly persistence: WorkflowPersistenceApi
  readonly agentRunner: WorkflowAgentRunnerApi
  readonly poolManager: ConcurrencyPoolManager
  readonly signalBroker: WorkflowSignalBrokerApi
  readonly engine: WorkflowEngine.WorkflowEngine["Service"]
  readonly invokeChild: <P, R>(
    child: RegisteredWorkflowHandle<P, R>,
    payload: P,
    options?: { readonly key?: string | undefined }
  ) => Effect.Effect<{
    readonly runId: string
    readonly outcome: "completed" | "stopped" | "skipped" | "cancelled"
    readonly value?: R | undefined
    readonly reason?: string | undefined
  }>
  readonly usedNames: Set<string>
  readonly activePools: Set<string>
  readonly isResuming: boolean
  readonly fireLoopMonitor?: FireLoopMonitorApi | undefined
  readonly onFireLoopHalt?: ((verdict: FireLoopVerdict, stepName: string) => Effect.Effect<void>) | undefined
}

export class WorkflowRunContext extends Context.Service<
  WorkflowRunContext,
  WorkflowRunContextApi
>()("openagents/workflows/WorkflowRunContext") {}

export type InWorkflowBody =
  | WorkflowRunContext
  | WorkflowEngine.WorkflowEngine
  | WorkflowEngine.WorkflowInstance

// ---- Step Recording Helpers ----

const upsertRunStep = (
  persistence: WorkflowPersistenceApi,
  runId: string,
  stepName: string,
  updater: (prev: WorkflowStepView | undefined, nowMs: number) => WorkflowStepView,
  runPatch?: (nowMs: number) => {
    readonly status?: "running" | "waiting" | "queued" | "paused"
    readonly detail?: string | null
    readonly incrementPauses?: boolean
  }
): Effect.Effect<void> =>
  Effect.gen(function*() {
    const nowMs = yield* Clock.currentTimeMillis
    yield* persistence.mutateRun(runId, (run) => {
      const idx = run.steps.findIndex((s) => s.name === stepName)
      const prev = idx >= 0 ? run.steps[idx] : undefined
      const nextStep = updater(prev, nowMs)
      const nextSteps =
        idx >= 0
          ? run.steps.map((s, i) => (i === idx ? nextStep : s))
          : [...run.steps, nextStep]
      const patch = runPatch?.(nowMs)
      return {
        ...run,
        ...(patch?.status !== undefined ? { status: patch.status } : {}),
        ...(patch?.detail !== undefined ? { detail: patch.detail } : {}),
        ...(patch?.incrementPauses ? { pauses: run.pauses + 1 } : {}),
        steps: nextSteps,
        updatedAtMs: nowMs
      }
    })
  })

const claimStepName = (
  name: string,
  internal = false
): Effect.Effect<WorkflowRunContextApi, never, WorkflowRunContext> =>
  Effect.flatMap(WorkflowRunContext, (ctx) => {
    const clean = name.trim()
    if (clean.length === 0) {
      return Effect.die(new Error("Workflow step name must not be empty."))
    }
    if (clean === "onEnd" && !internal) {
      return Effect.die(new Error('Step name "onEnd" is reserved for workflow cleanup.'))
    }
    if (clean.startsWith("@pool:") && !internal) {
      return Effect.die(
        new Error(`Step names starting with "@pool:" are reserved for concurrency pools ("${clean}").`)
      )
    }
    if (ctx.usedNames.has(clean)) {
      return Effect.die(
        new Error(
          `Duplicate step name "${clean}" in workflow "${ctx.workflowName}". Every step name must be unique within a run.`
        )
      )
    }
    ctx.usedNames.add(clean)
    return Effect.succeed(ctx)
  })

const makeStepContextForRun = (
  ctx: WorkflowRunContextApi,
  stepName: string
): StepContextApi => {
  const defaultKv: StepContextApi["kv"] = {
    get: (key) =>
      ctx.persistence
        .kvGet(ctx.projectId, key)
        .pipe(Effect.map((e) => e?.valueJson)),
    set: (key, valueJson) =>
      ctx.persistence.kvSet(ctx.projectId, key, valueJson).pipe(Effect.asVoid),
    delete: (key) =>
      ctx.persistence.kvDelete(ctx.projectId, key).pipe(Effect.asVoid),
    list: (prefix) =>
      ctx.persistence
        .kvList(ctx.projectId, prefix)
        .pipe(
          Effect.map((rows) =>
            rows.map((r) => ({ key: r.key, valueJson: r.valueJson }))
          )
        ),
    transaction: (effect) =>
      ctx.persistence.kvTransaction(ctx.projectId, (tx) => {
        const txStepCtx: StepContextApi = {
          ...stepCtx,
          kv: {
            get: tx.get,
            set: tx.set,
            delete: tx.delete,
            list: tx.list,
            transaction: (nested) => nested
          }
        }
        return Effect.provideService(effect, StepContext, txStepCtx)
      })
  }

  let signalCounter = 0
  const stepCtx: StepContextApi = {
    projectId: ctx.projectId,
    runId: ctx.runId,
    stepName,
    persistence: ctx.persistence,
    kv: defaultKv,
    signal: (address, value, options) =>
      ctx.signalBroker.send(ctx.projectId, address, value, {
        id:
          options?.id ??
          `${ctx.runId}/${stepName}/signal/${++signalCounter}`,
        ...(options?.ttl !== undefined
          ? { ttlMs: Duration.toMillis(Duration.fromInputUnsafe(options.ttl)) }
          : {})
      }),
    signalAll: (address, value) =>
      ctx.signalBroker.sendAll(ctx.projectId, address, value)
  }

  return stepCtx
}

// ---- `store`, `signal`, `signalAll` (callable inside `step` or `onEnd`) ----

export const store = {
  entry: <A, I>(key: string, schema: Schema.Codec<A, I>) => {
    const codec = Schema.fromJsonString(Schema.toCodecJson(schema))
    const decode = Schema.decodeEffect(codec)
    const encode = Schema.encodeEffect(codec)
    const invalid = (err: unknown) =>
      new StoreValueError({ key, problem: errorToLine(err) })

    const readFrom = (ctx: StepContextApi): Effect.Effect<Option.Option<A>, StoreValueError> =>
      Effect.flatMap(ctx.kv.get(key), (raw) =>
        raw === undefined
          ? Effect.succeed(Option.none<A>())
          : decode(raw).pipe(
              Effect.map(Option.some),
              Effect.mapError(invalid)
            )
      )

    const writeTo = (ctx: StepContextApi, value: A): Effect.Effect<void, StoreValueError> =>
      encode(value).pipe(
        Effect.mapError(invalid),
        Effect.flatMap((json) => ctx.kv.set(key, json))
      )

    return {
      key,
      get: Effect.flatMap(StepContext, readFrom),
      set: (value: A) => Effect.flatMap(StepContext, (ctx) => writeTo(ctx, value)),
      delete: Effect.flatMap(StepContext, (ctx) => ctx.kv.delete(key)),
      update: (
        fn: (current: Option.Option<A>) => A | undefined
      ): Effect.Effect<Option.Option<A>, StoreValueError, StepContext> =>
        Effect.flatMap(StepContext, (outerCtx) =>
          outerCtx.kv.transaction(
            Effect.gen(function*() {
              const txCtx = yield* StepContext
              const curr = yield* readFrom(txCtx)
              const next = fn(curr)
              if (next === undefined) {
                yield* txCtx.kv.delete(key)
                return Option.none<A>()
              }
              yield* writeTo(txCtx, next)
              return Option.some(next)
            })
          )
        )
    }
  },
  entries: <A, I>(
    prefix: string,
    schema: Schema.Codec<A, I>
  ): Effect.Effect<
    ReadonlyArray<{ readonly key: string; readonly value: A }>,
    StoreValueError,
    StepContext
  > => {
    const codec = Schema.fromJsonString(Schema.toCodecJson(schema))
    const decode = Schema.decodeEffect(codec)
    return Effect.flatMap(StepContext, (ctx) =>
      Effect.flatMap(ctx.kv.list(prefix), (rows) =>
        Effect.forEach(rows, (row) =>
          decode(row.valueJson).pipe(
            Effect.map((value) => ({ key: row.key, value })),
            Effect.mapError(
              (err) => new StoreValueError({ key: row.key, problem: errorToLine(err) })
            )
          )
        )
      )
    )
  },
  transaction: <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, R | StepContext> =>
    Effect.flatMap(StepContext, (ctx) => ctx.kv.transaction(effect))
}

export const signal = (
  address: SignalAddress,
  value: unknown,
  options?: { readonly id?: string | undefined; readonly ttl?: Duration.Input | undefined }
): Effect.Effect<"delivered" | "buffered", never, StepContext> =>
  Effect.flatMap(StepContext, (ctx) => ctx.signal(address, value, options))

export const signalAll = (
  address: { readonly channel: string; readonly workflow?: string | undefined },
  value: unknown
): Effect.Effect<number, never, StepContext> =>
  Effect.flatMap(StepContext, (ctx) => ctx.signalAll(address, value))

// ---- Memoized `step` & `step.try` ----

export interface StepRetryOptions {
  readonly times: number
  readonly schedule?: Schedule.Schedule<unknown, unknown> | undefined
}

export type StepTryOutcome<A> =
  | { readonly outcome: "done"; readonly value: A }
  | { readonly outcome: "failed"; readonly reason: string }

const stepTrySchema = <A, I>(returns: Schema.Codec<A, I>) =>
  Schema.Union([
    Schema.Struct({ outcome: Schema.Literal("done"), value: returns }),
    Schema.Struct({ outcome: Schema.Literal("failed"), reason: Schema.String })
  ])

const stepOutcomeSchema = <A, I>(returns: Schema.Codec<A, I>) =>
  Schema.Union([
    Schema.Struct({ _tag: Schema.Literal("ok"), value: returns }),
    Schema.Struct({ _tag: Schema.Literal("fire_loop_halt"), reason: Schema.String })
  ])

const runStepImpl = <A, I, E>(
  name: string,
  options: { readonly returns: Schema.Codec<A, I>; readonly retry?: StepRetryOptions | undefined },
  code: Effect.Effect<A, E, StepContext>
): Effect.Effect<A, StepFailed | WorkflowStop, InWorkflowBody> =>
  Effect.gen(function*() {
    const ctx = yield* claimStepName(name)
    const codec = Schema.toCodecJson(options.returns)
    const encodeResult = Schema.encodeEffect(codec)
    const fireLoopRunKey = `workflow:${ctx.runId}`

    const activity = Activity.make({
      name: `step/${name}`,
      success: stepOutcomeSchema(options.returns),
      error: StepFailed,
      execute: Effect.gen(function*() {
        let fireLoopHalt: FireLoopVerdict | null = null

        const runAttempt = Effect.gen(function*() {
          yield* upsertRunStep(
            ctx.persistence,
            ctx.runId,
            name,
            (prev, nowMs) => ({
              name,
              kind: "step",
              status: "running",
              attempts: (prev?.attempts ?? 0) + 1,
              startedAtMs: prev?.startedAtMs ?? nowMs,
              endedAtMs: null,
              detail: null,
              resultJson: prev?.resultJson ?? null,
              said: prev?.said ?? null
            }),
            () => ({ status: "running", detail: `step ${name}` })
          )
          const stepCtx = makeStepContextForRun(ctx, name)
          return yield* Effect.provideService(code, StepContext, stepCtx).pipe(
            Effect.catchCause((cause) => {
              if (Cause.hasInterruptsOnly(cause)) {
                return Effect.failCause(cause)
              }
              if (ctx.fireLoopMonitor !== undefined) {
                const reason = errorToLine(Cause.squash(cause))
                const verdict = ctx.fireLoopMonitor.recordEventSync(
                  fireLoopRunKey,
                  {
                    kind: "step_failed",
                    toolName: name,
                    toolArgs: name,
                    output: reason,
                    failed: true,
                    createdAtMs: Date.now()
                  },
                  { accountId: ctx.accountId }
                )
                if (verdict.shouldHalt) {
                  fireLoopHalt = verdict
                }
              }
              return Effect.failCause(cause)
            })
          )
        })

        const retryTimes = options.retry?.times ?? 0
        const tried =
          retryTimes > 0
            ? Effect.retry(runAttempt, {
                times: retryTimes,
                while: () => fireLoopHalt === null,
                ...(options.retry?.schedule !== undefined
                  ? { schedule: options.retry.schedule }
                  : {})
              })
            : runAttempt

        const stepOutcome = yield* tried.pipe(
          Effect.map((value) => ({ _tag: "ok" as const, value })),
          Effect.catchCause(
            (cause): Effect.Effect<{ readonly _tag: "fire_loop_halt"; readonly reason: string }, StepFailed> => {
              if (Cause.hasInterruptsOnly(cause)) {
                return Effect.failCause(cause as Cause.Cause<never>)
              }
              if (fireLoopHalt !== null) {
                const verdict: FireLoopVerdict = fireLoopHalt
                const haltReason = `Fire Loop halted workflow at step "${name}": ${verdict.rootCause}`
                return upsertRunStep(ctx.persistence, ctx.runId, name, (prev, nowMs) => ({
                  name,
                  kind: "step",
                  status: "failed",
                  attempts: prev?.attempts ?? 1,
                  startedAtMs: prev?.startedAtMs ?? nowMs,
                  endedAtMs: nowMs,
                  detail: `[fire_loop_halt] ${verdict.rootCause}`,
                  resultJson: prev?.resultJson ?? null,
                  said: prev?.said ?? null
                })).pipe(
                  Effect.andThen(ctx.poolManager.releaseAllForRun(ctx.runId)),
                  Effect.andThen(
                    ctx.onFireLoopHalt !== undefined
                      ? ctx.onFireLoopHalt(verdict, name).pipe(Effect.ignore)
                      : Effect.void
                  ),
                  Effect.as({ _tag: "fire_loop_halt" as const, reason: haltReason })
                )
              }
              const reason = errorToLine(Cause.squash(cause))
              return upsertRunStep(
                ctx.persistence,
                ctx.runId,
                name,
                (prev, nowMs) => ({
                  name,
                  kind: "step",
                  status: "failed",
                  attempts: prev?.attempts ?? 1,
                  startedAtMs: prev?.startedAtMs ?? nowMs,
                  endedAtMs: nowMs,
                  detail: reason,
                  resultJson: prev?.resultJson ?? null,
                  said: prev?.said ?? null
                }),
                () => ({
                  status: "paused",
                  detail: `${name}: ${reason}`,
                  incrementPauses: true
                })
              ).pipe(
                Effect.andThen(ctx.poolManager.releaseAllForRun(ctx.runId)),
                Effect.andThen(Effect.fail(new StepFailed({ step: name, reason })))
              )
            }
          )
        )

        if (stepOutcome._tag === "fire_loop_halt") {
          return stepOutcome
        }

        const value = stepOutcome.value

        if (ctx.fireLoopMonitor !== undefined) {
          ctx.fireLoopMonitor.recordEventSync(
            fireLoopRunKey,
            {
              kind: "step_completed",
              toolName: name,
              toolArgs: name,
              failed: false,
              progressMade: true,
              createdAtMs: Date.now()
            },
            { accountId: ctx.accountId }
          )
        }

        const encoded = yield* encodeResult(value).pipe(
          Effect.mapError(
            (err) =>
              new StepFailed({
                step: name,
                reason: `Step result failed schema encoding: ${errorToLine(err)}`
              })
          )
        )
        const resultJson = JSON.stringify(encoded ?? null)
        yield* upsertRunStep(ctx.persistence, ctx.runId, name, (prev, nowMs) => ({
          name,
          kind: "step",
          status: "completed",
          attempts: prev?.attempts ?? 1,
          startedAtMs: prev?.startedAtMs ?? nowMs,
          endedAtMs: nowMs,
          detail: null,
          resultJson,
          said: null
        }))
        return { _tag: "ok" as const, value }
      })
    })

    const resolved = yield* activity
    if (resolved._tag === "fire_loop_halt") {
      return yield* Effect.fail(new WorkflowStop({ reason: resolved.reason, skipped: false }))
    }
    return resolved.value
  })

export const step = Object.assign(
  <A, I, E>(
    name: string,
    options: { readonly returns: Schema.Codec<A, I>; readonly retry?: StepRetryOptions | undefined },
    code: Effect.Effect<A, E, StepContext>
  ): Effect.Effect<A, StepFailed | WorkflowStop, InWorkflowBody> => runStepImpl(name, options, code),
  {
    try: <A, I, E>(
      name: string,
      options: { readonly returns: Schema.Codec<A, I>; readonly retry?: StepRetryOptions | undefined },
      code: Effect.Effect<A, E, StepContext>
    ): Effect.Effect<StepTryOutcome<A>, StepFailed | WorkflowStop, InWorkflowBody> =>
      runStepImpl(
        name,
        { returns: stepTrySchema(options.returns), retry: options.retry },
        code.pipe(
          Effect.map((value): StepTryOutcome<A> => ({ outcome: "done", value })),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause as Cause.Cause<never>)
              : Effect.succeed<StepTryOutcome<A>>({
                  outcome: "failed",
                  reason: errorToLine(Cause.squash(cause))
                })
          )
        )
      )
  }
)

// ---- Multi-Provider `agent` & `agent.try` (with Schema validation + auto-correction) ----

export interface WorkflowAgentStepOptions<A = string, I = unknown> {
  readonly brief: string
  readonly title?: string | undefined
  readonly provider?: WorkflowProviderKind | undefined
  readonly providerAccountId?: string | undefined
  readonly runtimeId?: string | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
  readonly runtimeLabel?: string | undefined
  readonly model?: string | undefined
  readonly effort?: WorkflowEffortLevel | undefined
  readonly executionTarget?: WorkflowExecutionTarget | undefined
  readonly harness?: string | undefined
  readonly worktree?: WorkflowWorktreeSpec | undefined
  readonly thread?: { readonly threadId: string } | undefined
  readonly returns?: Schema.Codec<A, I> | undefined
  readonly maxCorrections?: number | undefined
}

export interface WorkflowAgentStepResult<A> {
  readonly value: A
  readonly thread: { readonly threadId: string }
  readonly provider: WorkflowProviderKind
  readonly providerAccountId?: string | undefined
  readonly runtimeId?: string | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
  readonly runtimeLabel?: string | undefined
  readonly model: string
  readonly executionTarget: WorkflowExecutionTarget
  readonly worktreeBranch?: string | undefined
  readonly reply: string
  readonly correctionsUsed: number
}

export type WorkflowAgentTryOutcome<A> =
  | ({ readonly outcome: "done" } & WorkflowAgentStepResult<A>)
  | { readonly outcome: "failed"; readonly reason: string; readonly thread?: { readonly threadId: string } | undefined }

const tryExtractJsonFromReply = (reply: string): unknown => {
  const trimmed = reply.trim()
  if (trimmed.length === 0) return undefined
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = fenced ? fenced[1]!.trim() : trimmed
  try {
    return JSON.parse(candidate)
  } catch {
    return undefined
  }
}

const deriveOutputJsonSchema = (schema: Schema.Top | undefined): unknown => {
  if (schema === undefined) return undefined
  try {
    const std = Schema.toStandardJSONSchemaV1(schema)
    return std["~standard"].jsonSchema.input({ target: "draft-2020-12" })
  } catch {
    return { type: "object", description: "Match the workflow step returns Schema." }
  }
}

const agentResultSchema = <A, I>(valueSchema: Schema.Codec<A, I>) =>
  Schema.Struct({
    value: valueSchema,
    thread: Schema.Struct({ threadId: Schema.String }),
    provider: Schema.Literals(["google", "openai", "anthropic", "openagents"]),
    providerAccountId: Schema.optional(Schema.String),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String),
    model: Schema.String,
    executionTarget: Schema.Literals(["cloud", "desktop"]),
    worktreeBranch: Schema.optional(Schema.String),
    reply: Schema.String,
    correctionsUsed: Schema.Number
  })

const runAgentImpl = <A = string, I = unknown>(
  name: string,
  options: WorkflowAgentStepOptions<A, I>,
  mode: "pause" | "return"
): Effect.Effect<WorkflowAgentTryOutcome<A>, StepFailed | WorkflowStop, InWorkflowBody> =>
  Effect.gen(function*() {
    const ctx = yield* claimStepName(name)
    const fireLoopRunKey = `workflow:${ctx.runId}`
    const valueSchema = (options.returns ?? Schema.String) as Schema.Codec<A, I>
    const resultStruct = agentResultSchema(valueSchema)
    const outcomeSchema = Schema.Union([
      Schema.Struct({
        outcome: Schema.Literal("done"),
        ...resultStruct.fields
      }),
      Schema.Struct({
        outcome: Schema.Literal("failed"),
        reason: Schema.String,
        thread: Schema.optional(Schema.Struct({ threadId: Schema.String }))
      }),
      Schema.Struct({
        outcome: Schema.Literal("fire_loop_halt"),
        reason: Schema.String
      })
    ])
    const decodeReturns =
      options.returns !== undefined
        ? Schema.decodeUnknownEffect(options.returns)
        : undefined
    const outputSchemaJson = deriveOutputJsonSchema(options.returns)
    const maxCorrections = Math.max(0, Math.min(5, options.maxCorrections ?? 2))

    const activity = Activity.make({
      name: `agent/${name}`,
      success: outcomeSchema,
      error: StepFailed,
      execute: Effect.gen(function*() {
        const providerHint = inferProviderFromModel(options.model, options.provider)
        const targetHint: WorkflowExecutionTarget = options.executionTarget ?? "cloud"
        let activeThreadId = options.thread?.threadId
        let lastError = "Agent step did not complete."
        let currentBrief = options.brief
        let fireLoopHalt: FireLoopVerdict | null = null

        const recordAgentFailure = (reason: string): FireLoopVerdict | null => {
          if (ctx.fireLoopMonitor === undefined) return null
          const verdict = ctx.fireLoopMonitor.recordEventSync(
            fireLoopRunKey,
            {
              kind: "step_failed",
              toolName: `agent:${name}`,
              toolArgs: options.brief.slice(0, 160),
              output: reason,
              failed: true,
              createdAtMs: Date.now()
            },
            { accountId: ctx.accountId }
          )
          return verdict.shouldHalt ? verdict : null
        }

        yield* upsertRunStep(
          ctx.persistence,
          ctx.runId,
          name,
          (prev, nowMs) => ({
            name,
            kind: "agent",
            status: "running",
            attempts: (prev?.attempts ?? 0) + 1,
            startedAtMs: prev?.startedAtMs ?? nowMs,
            endedAtMs: null,
            detail: null,
            resultJson: null,
            said: null,
            provider: providerHint,
            ...(options.providerAccountId !== undefined
              ? { providerAccountId: options.providerAccountId }
              : {}),
            ...(options.runtimeId !== undefined ? { runtimeId: options.runtimeId } : {}),
            ...(options.runtimeKind !== undefined ? { runtimeKind: options.runtimeKind } : {}),
            ...(options.runtimeLabel !== undefined ? { runtimeLabel: options.runtimeLabel } : {}),
            ...(options.model !== undefined ? { model: options.model } : {}),
            ...(options.effort !== undefined ? { effort: options.effort } : {}),
            executionTarget: targetHint,
            ...(activeThreadId !== undefined ? { threadId: activeThreadId } : {})
          }),
          () => ({ status: "running", detail: `agent ${name}` })
        )

        for (let correction = 0; correction <= maxCorrections; correction += 1) {
          const turnRes = yield* ctx.agentRunner
            .runTurn({
              runId: ctx.runId,
              projectId: ctx.projectId,
              accountId: ctx.accountId,
              workflowName: ctx.workflowName,
              stepName: name,
              title: options.title ?? `${ctx.workflowName}: ${name}`,
              brief: currentBrief,
              ...(options.provider !== undefined ? { provider: options.provider } : {}),
              ...(options.providerAccountId !== undefined
                ? { providerAccountId: options.providerAccountId }
                : {}),
              ...(options.runtimeId !== undefined ? { runtimeId: options.runtimeId } : {}),
              ...(options.runtimeKind !== undefined ? { runtimeKind: options.runtimeKind } : {}),
              ...(options.runtimeLabel !== undefined ? { runtimeLabel: options.runtimeLabel } : {}),
              ...(options.model !== undefined ? { model: options.model } : {}),
              ...(options.effort !== undefined ? { effort: options.effort } : {}),
              ...(options.executionTarget !== undefined
                ? { executionTarget: options.executionTarget }
                : {}),
              ...(options.harness !== undefined ? { harness: options.harness } : {}),
              ...(options.worktree !== undefined ? { worktree: options.worktree } : {}),
              ...(activeThreadId !== undefined ? { threadId: activeThreadId } : {}),
              ...(outputSchemaJson !== undefined ? { outputSchemaJson } : {}),
              correctionAttempt: correction
            })
            .pipe(Effect.result)

          if (Result.isFailure(turnRes)) {
            lastError = errorToLine(turnRes.failure)
            fireLoopHalt = recordAgentFailure(lastError)
            break
          }

          const turn = turnRes.success
          activeThreadId = turn.threadId

          if (turn.ending !== "completed") {
            lastError =
              turn.detail ?? `Agent turn ended with status "${turn.ending}".`
            fireLoopHalt = recordAgentFailure(lastError)
            break
          }

          if (decodeReturns === undefined) {
            const resolvedRuntimeId = turn.runtimeId ?? options.runtimeId
            const resolvedRuntimeKind = turn.runtimeKind ?? options.runtimeKind
            const resolvedRuntimeLabel = turn.runtimeLabel ?? options.runtimeLabel
            const donePayload = {
              outcome: "done" as const,
              value: turn.reply as unknown as A,
              thread: { threadId: turn.threadId },
              provider: turn.provider,
              ...(turn.providerAccountId !== undefined
                ? { providerAccountId: turn.providerAccountId }
                : {}),
              ...(resolvedRuntimeId !== undefined ? { runtimeId: resolvedRuntimeId } : {}),
              ...(resolvedRuntimeKind !== undefined ? { runtimeKind: resolvedRuntimeKind } : {}),
              ...(resolvedRuntimeLabel !== undefined
                ? { runtimeLabel: resolvedRuntimeLabel }
                : {}),
              model: turn.model,
              executionTarget: turn.executionTarget,
              ...(turn.worktreeBranch !== undefined
                ? { worktreeBranch: turn.worktreeBranch }
                : {}),
              reply: turn.reply,
              correctionsUsed: correction
            }
            yield* upsertRunStep(ctx.persistence, ctx.runId, name, (prev, nowMs) => ({
              name,
              kind: "agent",
              status: "completed",
              attempts: prev?.attempts ?? 1,
              startedAtMs: prev?.startedAtMs ?? nowMs,
              endedAtMs: nowMs,
              detail: null,
              resultJson: JSON.stringify(turn.reply),
              said: turn.reply,
              provider: turn.provider,
              ...(turn.providerAccountId !== undefined
                ? { providerAccountId: turn.providerAccountId }
                : {}),
              ...(resolvedRuntimeId !== undefined ? { runtimeId: resolvedRuntimeId } : {}),
              ...(resolvedRuntimeKind !== undefined ? { runtimeKind: resolvedRuntimeKind } : {}),
              ...(resolvedRuntimeLabel !== undefined
                ? { runtimeLabel: resolvedRuntimeLabel }
                : {}),
              model: turn.model,
              ...(turn.effort !== undefined ? { effort: turn.effort } : {}),
              executionTarget: turn.executionTarget,
              threadId: turn.threadId,
              ...(turn.worktreeBranch !== undefined
                ? { worktreeBranch: turn.worktreeBranch }
                : {})
            }))
            return donePayload
          }

          const candidate =
            turn.output !== undefined
              ? turn.output
              : tryExtractJsonFromReply(turn.reply)

          if (candidate !== undefined) {
            const decoded = yield* Effect.result(decodeReturns(candidate))
            if (Result.isSuccess(decoded)) {
              const resolvedRuntimeId = turn.runtimeId ?? options.runtimeId
              const resolvedRuntimeKind = turn.runtimeKind ?? options.runtimeKind
              const resolvedRuntimeLabel = turn.runtimeLabel ?? options.runtimeLabel
              const donePayload = {
                outcome: "done" as const,
                value: decoded.success,
                thread: { threadId: turn.threadId },
                provider: turn.provider,
                ...(turn.providerAccountId !== undefined
                  ? { providerAccountId: turn.providerAccountId }
                  : {}),
                ...(resolvedRuntimeId !== undefined ? { runtimeId: resolvedRuntimeId } : {}),
                ...(resolvedRuntimeKind !== undefined ? { runtimeKind: resolvedRuntimeKind } : {}),
                ...(resolvedRuntimeLabel !== undefined
                  ? { runtimeLabel: resolvedRuntimeLabel }
                  : {}),
                model: turn.model,
                executionTarget: turn.executionTarget,
                ...(turn.worktreeBranch !== undefined
                  ? { worktreeBranch: turn.worktreeBranch }
                  : {}),
                reply: turn.reply,
                correctionsUsed: correction
              }
              yield* upsertRunStep(ctx.persistence, ctx.runId, name, (prev, nowMs) => ({
                name,
                kind: "agent",
                status: "completed",
                attempts: prev?.attempts ?? 1,
                startedAtMs: prev?.startedAtMs ?? nowMs,
                endedAtMs: nowMs,
                detail:
                  correction > 0
                    ? `validated after ${correction} correction${correction === 1 ? "" : "s"}`
                    : null,
                resultJson: JSON.stringify(candidate),
                said: turn.reply,
                provider: turn.provider,
                ...(turn.providerAccountId !== undefined
                  ? { providerAccountId: turn.providerAccountId }
                  : {}),
                ...(resolvedRuntimeId !== undefined ? { runtimeId: resolvedRuntimeId } : {}),
                ...(resolvedRuntimeKind !== undefined ? { runtimeKind: resolvedRuntimeKind } : {}),
                ...(resolvedRuntimeLabel !== undefined
                  ? { runtimeLabel: resolvedRuntimeLabel }
                  : {}),
                model: turn.model,
                ...(turn.effort !== undefined ? { effort: turn.effort } : {}),
                executionTarget: turn.executionTarget,
                threadId: turn.threadId,
                ...(turn.worktreeBranch !== undefined
                  ? { worktreeBranch: turn.worktreeBranch }
                  : {})
              }))
              return donePayload
            }
            lastError = `Agent output failed schema validation: ${errorToLine(decoded.failure)}`
          } else {
            lastError = "Agent did not submit structured output matching the required schema."
          }

          const correctionHalt = recordAgentFailure(lastError)
          if (correctionHalt !== null) {
            fireLoopHalt = correctionHalt
            break
          }

          if (correction < maxCorrections) {
            currentBrief = `${lastError}\nDo not redo the work. Return only valid structured output matching the required schema.`
          }
        }

        if (fireLoopHalt !== null) {
          const haltReason = `Fire Loop halted workflow at agent step "${name}": ${fireLoopHalt.rootCause}`
          yield* upsertRunStep(ctx.persistence, ctx.runId, name, (prev, nowMs) => ({
            name,
            kind: "agent",
            status: "failed",
            attempts: prev?.attempts ?? 1,
            startedAtMs: prev?.startedAtMs ?? nowMs,
            endedAtMs: nowMs,
            detail: `[fire_loop_halt] ${fireLoopHalt!.rootCause}`,
            resultJson: null,
            said: null,
            provider: providerHint,
            ...(options.providerAccountId !== undefined
              ? { providerAccountId: options.providerAccountId }
              : {}),
            ...(options.runtimeId !== undefined ? { runtimeId: options.runtimeId } : {}),
            ...(options.runtimeKind !== undefined ? { runtimeKind: options.runtimeKind } : {}),
            ...(options.runtimeLabel !== undefined ? { runtimeLabel: options.runtimeLabel } : {}),
            ...(options.model !== undefined ? { model: options.model } : {}),
            executionTarget: targetHint,
            ...(activeThreadId !== undefined ? { threadId: activeThreadId } : {})
          }))
          yield* ctx.poolManager.releaseAllForRun(ctx.runId)
          if (ctx.onFireLoopHalt !== undefined) {
            yield* ctx.onFireLoopHalt(fireLoopHalt, name).pipe(Effect.ignore)
          }
          return { outcome: "fire_loop_halt" as const, reason: haltReason }
        }

        if (mode === "return") {
          yield* upsertRunStep(ctx.persistence, ctx.runId, name, (prev, nowMs) => ({
            name,
            kind: "agent",
            status: "failed",
            attempts: prev?.attempts ?? 1,
            startedAtMs: prev?.startedAtMs ?? nowMs,
            endedAtMs: nowMs,
            detail: lastError,
            resultJson: null,
            said: null,
            provider: providerHint,
            ...(options.providerAccountId !== undefined
              ? { providerAccountId: options.providerAccountId }
              : {}),
            ...(options.runtimeId !== undefined ? { runtimeId: options.runtimeId } : {}),
            ...(options.runtimeKind !== undefined ? { runtimeKind: options.runtimeKind } : {}),
            ...(options.runtimeLabel !== undefined ? { runtimeLabel: options.runtimeLabel } : {}),
            ...(options.model !== undefined ? { model: options.model } : {}),
            executionTarget: targetHint,
            ...(activeThreadId !== undefined ? { threadId: activeThreadId } : {})
          }))
          return {
            outcome: "failed" as const,
            reason: lastError,
            ...(activeThreadId !== undefined ? { thread: { threadId: activeThreadId } } : {})
          }
        }

        yield* upsertRunStep(
          ctx.persistence,
          ctx.runId,
          name,
          (prev, nowMs) => ({
            name,
            kind: "agent",
            status: "failed",
            attempts: prev?.attempts ?? 1,
            startedAtMs: prev?.startedAtMs ?? nowMs,
            endedAtMs: nowMs,
            detail: lastError,
            resultJson: null,
            said: null,
            provider: providerHint,
            ...(options.providerAccountId !== undefined
              ? { providerAccountId: options.providerAccountId }
              : {}),
            ...(options.runtimeId !== undefined ? { runtimeId: options.runtimeId } : {}),
            ...(options.runtimeKind !== undefined ? { runtimeKind: options.runtimeKind } : {}),
            ...(options.runtimeLabel !== undefined ? { runtimeLabel: options.runtimeLabel } : {}),
            ...(options.model !== undefined ? { model: options.model } : {}),
            executionTarget: targetHint,
            ...(activeThreadId !== undefined ? { threadId: activeThreadId } : {})
          }),
          () => ({
            status: "paused",
            detail: `${name}: ${lastError}`,
            incrementPauses: true
          })
        )
        yield* ctx.poolManager.releaseAllForRun(ctx.runId)
        return yield* Effect.fail(new StepFailed({ step: name, reason: lastError }))
      })
    })

    const resolved = yield* activity
    if (resolved.outcome === "fire_loop_halt") {
      return yield* Effect.fail(new WorkflowStop({ reason: resolved.reason, skipped: false }))
    }
    return resolved as WorkflowAgentTryOutcome<A>
  })

export const agent = Object.assign(
  <A = string, I = unknown>(
    name: string,
    options: WorkflowAgentStepOptions<A, I>
  ): Effect.Effect<WorkflowAgentStepResult<A>, StepFailed | WorkflowStop, InWorkflowBody> =>
    runAgentImpl(name, options, "pause").pipe(
      Effect.flatMap((res) =>
        res.outcome === "done"
          ? Effect.succeed(res)
          : Effect.fail(new StepFailed({ step: name, reason: res.reason }))
      )
    ),
  {
    try: <A = string, I = unknown>(
      name: string,
      options: WorkflowAgentStepOptions<A, I>
    ): Effect.Effect<WorkflowAgentTryOutcome<A>, StepFailed | WorkflowStop, InWorkflowBody> =>
      runAgentImpl(name, options, "return")
  }
)

// ---- Human `ask(...)` Approval Gate ----

export const AskResolutionSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("answered"),
    choice: Schema.String,
    reason: Schema.NullOr(Schema.String),
    answeredBy: Schema.String,
    answeredAtMs: Schema.Number
  }),
  Schema.Struct({
    outcome: Schema.Literal("withdrawn"),
    by: Schema.String,
    reason: Schema.NullOr(Schema.String)
  }),
  Schema.Struct({
    outcome: Schema.Literal("timed_out")
  })
])
export type AskResolution = typeof AskResolutionSchema.Type

export const askDeferredOf = (stepName: string) =>
  DurableDeferred.make(`ask/${stepName}`, { success: AskResolutionSchema })

export interface WorkflowAskOptions {
  readonly title: string
  readonly body?: string | undefined
  readonly choices: ReadonlyArray<string | WorkflowAskChoice>
  readonly kind?: string | undefined
  readonly links?: ReadonlyArray<WorkflowAskLink> | undefined
  readonly data?: unknown
  readonly threadId?: string | undefined
  readonly timeout?: Duration.Input | undefined
}

export interface WorkflowAskAnswer {
  readonly choice: string
  readonly reason: string | null
  readonly answeredBy: string
  readonly answeredAtMs: number
}

const normalizeChoices = (
  raw: ReadonlyArray<string | WorkflowAskChoice>
): ReadonlyArray<WorkflowAskChoice> =>
  raw.map((c) => (typeof c === "string" ? { value: c } : c))

export const ask = (
  name: string,
  options: WorkflowAskOptions
): Effect.Effect<Option.Option<WorkflowAskAnswer>, never, InWorkflowBody> =>
  Effect.gen(function*() {
    const ctx = yield* claimStepName(name)
    const choices = normalizeChoices(options.choices)
    if (choices.length === 0) {
      return yield* Effect.die(new Error(`ask("${name}") requires at least one choice.`))
    }

    const deferred = askDeferredOf(name)
    const timeoutDuration =
      options.timeout !== undefined
        ? Duration.fromInputUnsafe(options.timeout)
        : undefined

    yield* Activity.make({
      name: `ask/${name}/open`,
      execute: Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis
        const deadlineMs =
          timeoutDuration !== undefined
            ? nowMs + Duration.toMillis(timeoutDuration)
            : null
        const kindLabel =
          options.kind !== undefined ? ctx.asksLabels[options.kind] : undefined
        const question: WorkflowQuestionView = {
          runId: ctx.runId,
          workflowId: ctx.workflowId,
          workflowName: ctx.workflowName,
          projectId: ctx.projectId,
          stepName: name,
          title: options.title,
          ...(options.body !== undefined ? { body: options.body } : {}),
          ...(options.kind !== undefined ? { kind: options.kind } : {}),
          ...(kindLabel !== undefined ? { kindLabel } : {}),
          choices: [...choices],
          links: [...(options.links ?? [])],
          ...(options.data !== undefined ? { dataJson: JSON.stringify(options.data) } : {}),
          ...(options.threadId !== undefined ? { threadId: options.threadId } : {}),
          askedAtMs: nowMs,
          deadlineMs
        }
        yield* upsertRunStep(
          ctx.persistence,
          ctx.runId,
          name,
          (prev, ts) => ({
            name,
            kind: "ask",
            status: "running",
            attempts: (prev?.attempts ?? 0) + 1,
            startedAtMs: prev?.startedAtMs ?? ts,
            endedAtMs: null,
            detail: options.title,
            resultJson: null,
            said: null,
            ...(options.threadId !== undefined ? { threadId: options.threadId } : {})
          }),
          () => ({ status: "waiting", detail: `ask ${name}` })
        )
        yield* ctx.persistence.mutateRun(ctx.runId, (run) => ({
          ...run,
          openQuestions: [
            ...run.openQuestions.filter((q) => q.stepName !== name),
            question
          ],
          updatedAtMs: nowMs
        }))
      })
    })

    // Optional durable timeout race
    let resolution: AskResolution
    if (timeoutDuration !== undefined) {
      const clock = DurableClock.make({
        name: `ask-timeout/${name}`,
        duration: timeoutDuration
      })
      const instance = yield* WorkflowEngine.WorkflowInstance
      yield* ctx.engine.scheduleClock(instance.workflow, {
        executionId: ctx.runId,
        clock
      })
      const raced = yield* Effect.raceFirst(
        DurableDeferred.await(deferred),
        DurableDeferred.await(clock.deferred).pipe(
          Effect.as<AskResolution>({ outcome: "timed_out" })
        )
      )
      resolution = raced
    } else {
      resolution = yield* DurableDeferred.await(deferred)
    }

    yield* Activity.make({
      name: `ask/${name}/close`,
      execute: Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis
        const detail =
          resolution.outcome === "answered"
            ? resolution.reason
              ? `${resolution.choice}: ${resolution.reason}`
              : resolution.choice
            : resolution.outcome === "withdrawn"
              ? `withdrawn by ${resolution.by}${resolution.reason ? `: ${resolution.reason}` : ""}`
              : "timed out"
        yield* upsertRunStep(
          ctx.persistence,
          ctx.runId,
          name,
          (prev, ts) => ({
            name,
            kind: "ask",
            status: "completed",
            attempts: prev?.attempts ?? 1,
            startedAtMs: prev?.startedAtMs ?? ts,
            endedAtMs: ts,
            detail,
            resultJson: JSON.stringify(resolution),
            said: null,
            ...(prev?.threadId !== undefined ? { threadId: prev.threadId } : {})
          }),
          () => ({ status: "running", detail: null })
        )
        yield* ctx.persistence.mutateRun(ctx.runId, (run) => ({
          ...run,
          openQuestions: run.openQuestions.filter((q) => q.stepName !== name),
          updatedAtMs: nowMs
        }))
      })
    })

    if (resolution.outcome !== "answered") {
      return Option.none()
    }
    return Option.some({
      choice: resolution.choice,
      reason: resolution.reason,
      answeredBy: resolution.answeredBy,
      answeredAtMs: resolution.answeredAtMs
    })
  })

// ---- Durable `wait(...)` ----

export const WaitResolutionSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("signalled"),
    payloadJson: Schema.String
  }),
  Schema.Struct({
    outcome: Schema.Literal("timed_out")
  })
])
export type WaitResolution = typeof WaitResolutionSchema.Type

export const waitDeferredOf = (stepName: string) =>
  DurableDeferred.make(`wait/${stepName}`, { success: WaitResolutionSchema })

export const wait = <A, I>(
  name: string,
  options: {
    readonly returns: Schema.Codec<A, I>
    readonly channel?: string | undefined
    readonly timeout?: Duration.Input | undefined
  }
): Effect.Effect<Option.Option<A>, StepFailed, InWorkflowBody> =>
  Effect.gen(function*() {
    const ctx = yield* claimStepName(name)
    const deferred = waitDeferredOf(name)
    const codec = Schema.fromJsonString(Schema.toCodecJson(options.returns))
    const decode = Schema.decodeEffect(codec)
    const timeoutDuration =
      options.timeout !== undefined
        ? Duration.fromInputUnsafe(options.timeout)
        : undefined

    const buffered = yield* Activity.make({
      name: `wait/${name}/open`,
      success: Schema.NullOr(Schema.String),
      execute: Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis
        yield* upsertRunStep(
          ctx.persistence,
          ctx.runId,
          name,
          (prev, ts) => ({
            name,
            kind: "wait",
            status: "running",
            attempts: (prev?.attempts ?? 0) + 1,
            startedAtMs: prev?.startedAtMs ?? ts,
            endedAtMs: null,
            detail: options.channel ? `channel ${options.channel}` : `wait ${name}`,
            resultJson: null,
            said: null
          }),
          () => ({ status: "waiting", detail: `wait ${name}` })
        )

        // Check for buffered signal already waiting for this run/wait or workflow/channel!
        const directSignals = yield* ctx.persistence.listBufferedSignals({
          projectId: ctx.projectId,
          targetRunId: ctx.runId,
          waitName: name,
          nowMs
        })
        const channelSignals =
          directSignals.length === 0 && options.channel !== undefined
            ? yield* ctx.persistence.listBufferedSignals({
                projectId: ctx.projectId,
                workflowName: ctx.workflowName,
                channel: options.channel,
                nowMs
              })
            : []
        const first = directSignals[0] ?? channelSignals[0]
        if (first !== undefined) {
          const consumed = yield* ctx.persistence.consumeSignal(first.signalId, nowMs)
          if (consumed !== null) {
            return consumed.payloadJson
          }
        }

        yield* ctx.signalBroker.registerOpenWait({
          projectId: ctx.projectId,
          runId: ctx.runId,
          workflowName: ctx.workflowName,
          waitName: name,
          ...(options.channel !== undefined ? { channel: options.channel } : {}),
          deferredName: deferred.name
        })
        return null
      })
    })

    let resolution: WaitResolution
    if (buffered !== null) {
      resolution = { outcome: "signalled", payloadJson: buffered }
    } else if (timeoutDuration !== undefined) {
      const clock = DurableClock.make({
        name: `wait-timeout/${name}`,
        duration: timeoutDuration
      })
      const instance = yield* WorkflowEngine.WorkflowInstance
      yield* ctx.engine.scheduleClock(instance.workflow, {
        executionId: ctx.runId,
        clock
      })
      resolution = yield* Effect.raceFirst(
        DurableDeferred.await(deferred),
        DurableDeferred.await(clock.deferred).pipe(
          Effect.as<WaitResolution>({ outcome: "timed_out" })
        )
      )
    } else {
      resolution = yield* DurableDeferred.await(deferred)
    }

    yield* Activity.make({
      name: `wait/${name}/close`,
      execute: Effect.gen(function*() {
        yield* ctx.signalBroker.unregisterOpenWait(ctx.runId, name)
        yield* upsertRunStep(
          ctx.persistence,
          ctx.runId,
          name,
          (prev, ts) => ({
            name,
            kind: "wait",
            status: "completed",
            attempts: prev?.attempts ?? 1,
            startedAtMs: prev?.startedAtMs ?? ts,
            endedAtMs: ts,
            detail: resolution.outcome === "timed_out" ? "timed out" : null,
            resultJson:
              resolution.outcome === "signalled" ? resolution.payloadJson : null,
            said: null
          }),
          () => ({ status: "running", detail: null })
        )
      })
    })

    if (resolution.outcome !== "signalled") {
      return Option.none()
    }
    const decoded = yield* decode(resolution.payloadJson).pipe(
      Effect.mapError(
        (err) =>
          new StepFailed({
            step: name,
            reason: `Signal payload failed schema validation: ${errorToLine(err)}`
          })
      )
    )
    return Option.some(decoded)
  })

// ---- Durable `sleep(...)` ----

export const sleep = (
  name: string,
  duration: Duration.Input
): Effect.Effect<void, never, InWorkflowBody> =>
  Effect.gen(function*() {
    const ctx = yield* claimStepName(name)
    const dur = Duration.fromInputUnsafe(duration)
    yield* Activity.make({
      name: `sleep/${name}/open`,
      execute: Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis
        const wakeIso = new Date(nowMs + Duration.toMillis(dur)).toISOString()
        yield* upsertRunStep(
          ctx.persistence,
          ctx.runId,
          name,
          (prev, ts) => ({
            name,
            kind: "sleep",
            status: "running",
            attempts: (prev?.attempts ?? 0) + 1,
            startedAtMs: prev?.startedAtMs ?? ts,
            endedAtMs: null,
            detail: wakeIso,
            resultJson: null,
            said: null
          }),
          () => ({ status: "waiting", detail: `sleep ${name}` })
        )
      })
    })
    yield* DurableClock.sleep({
      name: `sleep/${name}`,
      duration: dur,
      inMemoryThreshold: Duration.zero
    })
    yield* Activity.make({
      name: `sleep/${name}/close`,
      execute: upsertRunStep(
        ctx.persistence,
        ctx.runId,
        name,
        (prev, ts) => ({
          name,
          kind: "sleep",
          status: "completed",
          attempts: prev?.attempts ?? 1,
          startedAtMs: prev?.startedAtMs ?? ts,
          endedAtMs: ts,
          detail: null,
          resultJson: null,
          said: null
        }),
        () => ({ status: "running", detail: null })
      )
    })
  })

// ---- Concurrency Pool `within(pool, { limit }, body)` ----

export const within = <A, E, R>(
  pool: string,
  options: { readonly limit: number },
  body: Effect.Effect<A, E, R>
): Effect.Effect<A, E | StepFailed, R | InWorkflowBody> =>
  Effect.gen(function*() {
    const ctx = yield* WorkflowRunContext
    const cleanPool = pool.trim()
    if (cleanPool.length === 0) {
      return yield* Effect.die(new Error("within() pool name must not be empty."))
    }
    if (ctx.activePools.has(cleanPool)) {
      return yield* Effect.fail(
        new StepFailed({
          step: `@pool:${cleanPool}`,
          reason: `Re-entrant within("${cleanPool}") detected in workflow "${ctx.workflowName}". Avoid nesting the same concurrency pool.`
        })
      )
    }

    let stepName = `@pool:${cleanPool}`
    let suffix = 2
    while (ctx.usedNames.has(stepName)) {
      stepName = `@pool:${cleanPool}#${suffix}`
      suffix += 1
    }
    ctx.usedNames.add(stepName)

    const limit = Math.max(1, Math.floor(options.limit))
    const storedRun = yield* ctx.persistence.getRun(ctx.runId)
    const hadHoldBefore = storedRun?.journal.poolHolds[stepName] !== undefined

    yield* upsertRunStep(
      ctx.persistence,
      ctx.runId,
      stepName,
      (prev, ts) => ({
        name: stepName,
        kind: "queue",
        status: "running",
        attempts: (prev?.attempts ?? 0) + 1,
        startedAtMs: prev?.startedAtMs ?? ts,
        endedAtMs: null,
        detail: `pool ${cleanPool} (limit ${limit})`,
        resultJson: null,
        said: null,
        poolName: cleanPool,
        queueAhead: ctx.poolManager.snapshotPool(cleanPool).queued
      }),
      () => ({ status: "queued", detail: `queue ${cleanPool}` })
    )

    const { holderId } = yield* ctx.poolManager.acquire({
      pool: cleanPool,
      limit,
      runId: ctx.runId,
      stepName,
      priority: ctx.isResuming && hadHoldBefore
    })

    const acquiredAtMs = yield* Clock.currentTimeMillis
    ctx.activePools.add(cleanPool)
    yield* ctx.persistence.mutateRun(ctx.runId, (run) => ({
      ...run,
      status: "running",
      detail: null,
      journal: {
        ...run.journal,
        poolHolds: {
          ...run.journal.poolHolds,
          [stepName]: { pool: cleanPool, limit, stepName, acquiredAtMs }
        }
      },
      updatedAtMs: acquiredAtMs
    }))

    return yield* body.pipe(
      Effect.ensuring(
        Effect.gen(function*() {
          ctx.activePools.delete(cleanPool)
          yield* ctx.poolManager.release(cleanPool, holderId)
          yield* upsertRunStep(ctx.persistence, ctx.runId, stepName, (prev, ts) => ({
            name: stepName,
            kind: "queue",
            status: "completed",
            attempts: prev?.attempts ?? 1,
            startedAtMs: prev?.startedAtMs ?? ts,
            endedAtMs: ts,
            detail: `released ${cleanPool}`,
            resultJson: null,
            said: null,
            poolName: cleanPool
          }))
          yield* ctx.persistence.mutateRun(ctx.runId, (run) => {
            const nextHolds = { ...run.journal.poolHolds }
            delete nextHolds[stepName]
            return {
              ...run,
              journal: { ...run.journal, poolHolds: nextHolds }
            }
          })
        })
      )
    )
  })

// ---- Metadata & Control Flow Primitives ----

export const title = (
  text: string
): Effect.Effect<void, never, InWorkflowBody> =>
  Effect.flatMap(WorkflowRunContext, (ctx) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      const trimmed = text.trim().slice(0, 200)
      if (trimmed.length === 0) return
      yield* ctx.persistence.mutateRun(ctx.runId, (run) => ({
        ...run,
        title: trimmed,
        updatedAtMs: nowMs
      }))
    })
  )

export const tags = (
  tagList: ReadonlyArray<string>
): Effect.Effect<void, never, InWorkflowBody> =>
  Effect.flatMap(WorkflowRunContext, (ctx) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      const clean = [...new Set(tagList.map((t) => t.trim()).filter((t) => t.length > 0))]
      yield* ctx.persistence.mutateRun(ctx.runId, (run) => ({
        ...run,
        tags: clean,
        updatedAtMs: nowMs
      }))
    })
  )

export const subject = (
  ref: WorkflowRunSubject
): Effect.Effect<void, never, InWorkflowBody> =>
  Effect.flatMap(WorkflowRunContext, (ctx) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      yield* ctx.persistence.mutateRun(ctx.runId, (run) => ({
        ...run,
        subject: ref,
        updatedAtMs: nowMs
      }))
    })
  )

export const stop = (reason: string): Effect.Effect<never, WorkflowStop> =>
  Effect.fail(new WorkflowStop({ reason, skipped: false }))

export const skip = (reason: string): Effect.Effect<never, WorkflowStop> =>
  Effect.fail(new WorkflowStop({ reason, skipped: true }))

export const invoke = <P, R>(
  name: string,
  child: RegisteredWorkflowHandle<P, R>,
  payload: P,
  options?: { readonly key?: string | undefined }
): Effect.Effect<
  {
    readonly runId: string
    readonly outcome: "completed" | "stopped" | "skipped" | "cancelled"
    readonly value?: R | undefined
    readonly reason?: string | undefined
  },
  never,
  InWorkflowBody
> =>
  Effect.gen(function*() {
    const ctx = yield* claimStepName(name)
    return yield* Activity.make({
      name: `invoke/${name}`,
      success: Schema.Unknown as Schema.Codec<{
        readonly runId: string
        readonly outcome: "completed" | "stopped" | "skipped" | "cancelled"
        readonly value?: R | undefined
        readonly reason?: string | undefined
      }>,
      execute: Effect.gen(function*() {
        yield* upsertRunStep(ctx.persistence, ctx.runId, name, (prev, ts) => ({
          name,
          kind: "run",
          status: "running",
          attempts: (prev?.attempts ?? 0) + 1,
          startedAtMs: prev?.startedAtMs ?? ts,
          endedAtMs: null,
          detail: child.name,
          resultJson: null,
          said: null
        }))
        const outcome = yield* ctx.invokeChild(child, payload, options)
        yield* upsertRunStep(ctx.persistence, ctx.runId, name, (prev, ts) => ({
          name,
          kind: "run",
          status: outcome.outcome === "completed" ? "completed" : "cancelled",
          attempts: prev?.attempts ?? 1,
          startedAtMs: prev?.startedAtMs ?? ts,
          endedAtMs: ts,
          detail: outcome.reason ?? outcome.outcome,
          resultJson: outcome.value !== undefined ? JSON.stringify(outcome.value) : null,
          said: null,
          childRunId: outcome.runId
        }))
        return outcome
      })
    })
  })

// ---- `defineWorkflow` ----

export interface WorkflowEndInfo {
  readonly id: string
  readonly outcome: "completed" | "stopped" | "skipped" | "cancelled"
  readonly reason?: string | undefined
}

export interface DefineWorkflowOptions<
  PayloadSchema extends Workflow.AnyStructSchema,
  ReturnsSchema extends Schema.Top
> {
  readonly version: number
  readonly description?: string | undefined
  readonly payload: PayloadSchema
  readonly returns?: ReturnsSchema | undefined
  readonly concurrency?: number | undefined
  readonly asks?: Readonly<Record<string, string>> | undefined
  readonly triggers?: ReadonlyArray<WorkflowTriggerConfig> | undefined
  readonly onEnd?: (
    payload: PayloadSchema["Type"],
    end: WorkflowEndInfo
  ) => Effect.Effect<void, unknown, StepContext>
}

const WorkflowBodyError = Schema.Union([StepFailed, WorkflowStop])

export interface RegisteredWorkflowHandle<P = any, R = any> {
  readonly name: string
  readonly version: number
  readonly description: string
  readonly tag: string
  readonly payloadSchema: Schema.Codec<any, any>
  readonly returnsSchema: Schema.Codec<any, any>
  readonly concurrency?: number | undefined
  readonly asks: Readonly<Record<string, string>>
  readonly triggers: ReadonlyArray<WorkflowTriggerConfig>
  readonly effectWorkflow: Workflow.Workflow<
    string,
    Schema.Struct<Record<string, Schema.Codec<any, any>>>,
    Schema.Codec<any, any>,
    typeof WorkflowBodyError
  >
  readonly body: (
    payload: P,
    run: { readonly id: string }
  ) => Effect.Effect<R, StepFailed | WorkflowStop, InWorkflowBody>
  readonly onEnd?:
    | ((payload: P, end: WorkflowEndInfo) => Effect.Effect<void, unknown, StepContext>)
    | undefined
}

export const defineWorkflow = <
  PayloadSchema extends Workflow.AnyStructSchema,
  ReturnsSchema extends Schema.Top = typeof Schema.Unknown
>(
  name: string,
  options: DefineWorkflowOptions<PayloadSchema, ReturnsSchema>,
  body: (
    payload: PayloadSchema["Type"],
    run: { readonly id: string }
  ) => Effect.Effect<
    ReturnsSchema["Type"],
    StepFailed | WorkflowStop,
    InWorkflowBody
  >
): RegisteredWorkflowHandle<PayloadSchema["Type"], ReturnsSchema["Type"]> => {
  const tag = `${name}@v${options.version}`
  const returnsSchema = (options.returns ?? Schema.Unknown) as ReturnsSchema
  const effectWorkflow = Workflow.make(tag, {
    payload: options.payload,
    idempotencyKey: (payload) => JSON.stringify(payload),
    success: returnsSchema,
    error: WorkflowBodyError,
    annotations: Context.make(Workflow.SuspendOnFailure, true)
  })

  return {
    name,
    version: options.version,
    description: options.description ?? "",
    tag,
    payloadSchema: options.payload as unknown as Schema.Codec<any, any>,
    returnsSchema: returnsSchema as unknown as Schema.Codec<any, any>,
    ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}),
    asks: { ...(options.asks ?? {}) },
    triggers: [...(options.triggers ?? [])],
    effectWorkflow: effectWorkflow as unknown as RegisteredWorkflowHandle["effectWorkflow"],
    body,
    ...(options.onEnd !== undefined ? { onEnd: options.onEnd } : {})
  }
}

export const makeStepContextForOnEnd = (
  ctx: WorkflowRunContextApi
): StepContextApi => makeStepContextForRun(ctx, "onEnd")
