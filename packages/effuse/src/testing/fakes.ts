/**
 * First-Party Deterministic Subsystem Test Fakes & `VirtualClock` (`@openagentsinc/effuse/testing`).
 *
 * Exports:
 *   - `VirtualClock` / `makeVirtualClock` / `VirtualClockLayer` (with `onTick` listener hook)
 *   - `DbTestLayer` & `RefreshDatabase` (per-scope `SAVEPOINT` rollback isolation)
 *   - `QueueTest` & `QueueTestLayer` (`makeQueueTestLayer`)
 *   - `WorkflowTest` & `WorkflowTestLayer` (`makeWorkflowTestLayer`)
 *   - `MailTest` & `MailTestLayer` (`makeMailTestLayer`)
 *   - `NotificationTest` & `NotificationTestLayer` (`makeNotificationTestLayer`)
 *   - `StorageTest` & `StorageTestLayer` (`makeStorageTestLayer`)
 *   - `CacheTest` & `CacheTestLayer` (`makeCacheTestLayer`)
 *   - `EventTest` & `EventTestLayer` (`makeEventTestLayer`)
 *   - `BroadcastTest` & `BroadcastTestLayer` (`makeBroadcastTestLayer`)
 *   - `HttpClientTest` & `HttpClientTestLayer` (`makeHttpClientTestLayer`)
 */
import { Clock, Context, Deferred, Duration, Effect, Layer, Option, Schema } from "effect"
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse
} from "effect/http"
import {
  Broadcast,
  type BroadcastDeliveryReceipt,
  type BroadcastEnvelope,
  type BroadcastHub,
  type ChannelRegistry,
  createBroadcastHub,
  createChannelRegistry
} from "../server/broadcast.js"
import { Cache } from "../server/cache.js"
import { Db, type DbError, makeDbService } from "../server/db.js"
import {
  type AnyListenerDefinition,
  type EventDefinition,
  Events
} from "../server/events.js"
import {
  Mail,
  type MailableDefinition,
  type RenderedMailEnvelope
} from "../server/mail.js"
import {
  type MigrationDefinition,
  type MigrationError,
  Migrations
} from "../server/migrations.js"
import {
  type NotificationChannel,
  type NotificationDefinition,
  Notifications,
  type NotificationsApi
} from "../server/notifications.js"
import {
  type BatchStats,
  type BoundJobInvocation,
  type DispatchBatchOptions,
  type DispatchJobOptions,
  type JobDefinition,
  type JobId,
  makeQueueService,
  Queue,
  type QueueApi,
  QueueError
} from "../server/queue.js"
import { Storage } from "../server/storage.js"
import {
  createWorkflowTables,
  makeWorkflowService,
  type MakeWorkflowLayerOptions,
  Workflow,
  type WorkflowApi,
  type WorkflowError,
  WorkflowService
} from "../server/workflow.js"

export class TestAssertionError extends Schema.TaggedError<TestAssertionError>()(
  "TestAssertionError",
  {
    assertion: Schema.String,
    message: Schema.String
  }
) {}

// ============================================================================
// 1. Synchronized `VirtualClock` (Effect `Clock` + `TestClock` + `onTick` hook)
// ============================================================================

interface ScheduledSleepWaiter {
  readonly wakeAtMs: number
  readonly seq: number
  readonly deferred: Deferred.Deferred<void>
}

export interface VirtualClockController {
  readonly clock: Clock.Clock
  readonly nowMs: () => number
  readonly nowIso: () => string
  readonly onTick: (listener: (epochMs: number) => void) => () => void
  readonly setUtc: (utcIsoOrMs: string | number | Date) => Effect.Effect<void>
  readonly travel: (duration: Duration.Input) => Effect.Effect<void>
  readonly travelMs: (deltaMs: number) => Effect.Effect<void>
}

export function makeVirtualClock(
  initialUtc: string | number | Date = "2026-12-25T00:00:00.000Z"
): VirtualClockController {
  const initialMs =
    typeof initialUtc === "number"
      ? Math.trunc(initialUtc)
      : initialUtc instanceof Date
        ? initialUtc.getTime()
        : new Date(initialUtc).getTime()

  let currentMs = Number.isFinite(initialMs) ? initialMs : 1_798_156_800_000
  let monotonicMs = 0
  let waiterSeq = 0
  const waiters: Array<ScheduledSleepWaiter> = []
  const tickListeners = new Set<(epochMs: number) => void>()

  const notifyTick = (ms: number): void => {
    const truncated = Math.trunc(ms)
    for (const fn of tickListeners) {
      fn(truncated)
    }
  }

  const wakeDueWaiters = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      waiters.sort((a, b) => a.wakeAtMs - b.wakeAtMs || a.seq - b.seq)
      while (waiters.length > 0 && waiters[0]!.wakeAtMs <= currentMs) {
        const due = waiters.shift()!
        yield* Deferred.succeed(due.deferred, undefined)
      }
      yield* Clock.clockWith((activeClock) => {
        if (
          activeClock !== clockImpl &&
          "setTime" in activeClock &&
          typeof (activeClock as { setTime?: unknown }).setTime === "function"
        ) {
          return (activeClock as { setTime: (ts: number) => Effect.Effect<void> }).setTime(
            currentMs
          )
        }
        return Effect.void
      })
    })

  const advanceTo = (targetMs: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      const next = Math.trunc(targetMs)
      const delta = next - currentMs
      if (delta > 0) {
        monotonicMs += delta
      }
      currentMs = next
      notifyTick(currentMs)
      yield* wakeDueWaiters()
    })

  const clockImpl: Clock.Clock = {
    currentTimeMillisUnsafe: () => currentMs,
    currentTimeMillis: Effect.sync(() => currentMs),
    currentTimeNanosUnsafe: () => BigInt(currentMs) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(currentMs) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(monotonicMs) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(monotonicMs) * 1_000_000n),
    sleep: (duration: Duration.Duration) =>
      Effect.gen(function* () {
        const ms = Math.max(0, Math.trunc(Duration.toMillis(duration)))
        if (ms === 0) {
          yield* Effect.yieldNow
          return
        }
        const def = yield* Deferred.make<void>()
        waiterSeq += 1
        const entry: ScheduledSleepWaiter = {
          wakeAtMs: currentMs + ms,
          seq: waiterSeq,
          deferred: def
        }
        waiters.push(entry)
        return yield* Effect.onInterrupt(Deferred.await(def), () =>
          Effect.sync(() => {
            const idx = waiters.indexOf(entry)
            if (idx >= 0) waiters.splice(idx, 1)
          })
        )
      })
  }

  return {
    clock: clockImpl,
    nowMs: () => currentMs,
    nowIso: () => new Date(currentMs).toISOString(),
    onTick: (listener) => {
      tickListeners.add(listener)
      return () => {
        tickListeners.delete(listener)
      }
    },
    setUtc: (utcIsoOrMs) => {
      const parsed =
        typeof utcIsoOrMs === "number"
          ? utcIsoOrMs
          : utcIsoOrMs instanceof Date
            ? utcIsoOrMs.getTime()
            : new Date(utcIsoOrMs).getTime()
      return advanceTo(parsed)
    },
    travelMs: (deltaMs) => advanceTo(currentMs + Math.trunc(deltaMs)),
    travel: (duration) => {
      const deltaMs = Math.trunc(Duration.toMillis(Duration.fromInputUnsafe(duration)))
      return advanceTo(currentMs + deltaMs)
    }
  }
}

export class VirtualClockService extends Context.Service<
  VirtualClockService,
  VirtualClockController
>()("@openagentsinc/effuse/testing/VirtualClock") {}

export function VirtualClockLayer(
  initialUtc?: string | number | Date | undefined
): Layer.Layer<VirtualClockService> {
  return Layer.effectContext(
    Effect.sync(() => {
      const vc = makeVirtualClock(initialUtc)
      return Context.empty().pipe(
        Context.add(VirtualClockService, vc),
        Context.add(Clock.Clock, vc.clock)
      )
    })
  )
}

export const travel = (duration: Duration.Input): Effect.Effect<void> =>
  Effect.gen(function* () {
    const opt = yield* Effect.serviceOption(VirtualClockService)
    if (Option.isSome(opt)) {
      yield* opt.value.travel(duration)
      return
    }
    yield* Clock.clockWith((activeClock) =>
      "adjust" in activeClock &&
      typeof (activeClock as { adjust?: unknown }).adjust === "function"
        ? (activeClock as { adjust: (d: Duration.Input) => Effect.Effect<void> }).adjust(duration)
        : Effect.void
    )
  })

export const VirtualClock = Object.assign(VirtualClockService, {
  make: makeVirtualClock,
  layer: VirtualClockLayer,
  setUtc: (utcIsoOrMs: string | number | Date): Effect.Effect<void> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(VirtualClockService)
      if (Option.isSome(opt)) {
        yield* opt.value.setUtc(utcIsoOrMs)
        return
      }
      const ms =
        typeof utcIsoOrMs === "number"
          ? utcIsoOrMs
          : utcIsoOrMs instanceof Date
            ? utcIsoOrMs.getTime()
            : new Date(utcIsoOrMs).getTime()
      yield* Clock.clockWith((activeClock) =>
        "setTime" in activeClock &&
        typeof (activeClock as { setTime?: unknown }).setTime === "function"
          ? (activeClock as { setTime: (ts: number) => Effect.Effect<void> }).setTime(ms)
          : Effect.void
      )
    }),
  travel,
  travelMs: (deltaMs: number): Effect.Effect<void> => travel(Duration.millis(deltaMs)),
  nowMs: (): Effect.Effect<number> => Clock.currentTimeMillis,
  nowIso: (): Effect.Effect<string> =>
    Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString()),
  onTick: (listener: (epochMs: number) => void): Effect.Effect<() => void> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(VirtualClockService)
      if (Option.isSome(opt)) {
        return opt.value.onTick(listener)
      }
      return () => {}
    })
})

// ============================================================================
// 2. `DbTestLayer` & `RefreshDatabase` (Per-Test Savepoint Rollback Isolation)
// ============================================================================

export interface DbTestLayerOptions {
  readonly url?: string | undefined
  readonly migrations?: ReadonlyArray<MigrationDefinition> | undefined
  readonly schemaSql?: string | undefined
}

export function RefreshDatabase<A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | DbError, R | Db> {
  return Effect.gen(function* () {
    const db = yield* Db
    let result!: A
    const sentinelRollback = { _tag: "__RefreshDatabaseRollback__" } as const
    const txExit = yield* Effect.exit(
      db.transaction(
        Effect.gen(function* () {
          result = yield* effect
          return yield* Effect.fail(sentinelRollback)
        })
      )
    )
    if (txExit._tag === "Failure") {
      const errOpt = Option.fromNullishOr(
        txExit.cause.reasons.find((r) => r._tag === "Fail") as
          | { readonly error: unknown }
          | undefined
      )
      if (
        Option.isSome(errOpt) &&
        typeof errOpt.value.error === "object" &&
        errOpt.value.error !== null &&
        (errOpt.value.error as { readonly _tag?: unknown })._tag ===
          "__RefreshDatabaseRollback__"
      ) {
        return result
      }
      return yield* txExit as unknown as Effect.Effect<A, E | DbError, R>
    }
    return result
  })
}

export function DbTestLayer(
  options: DbTestLayerOptions = {}
): Layer.Layer<Db, DbError | MigrationError> {
  return Layer.effect(
    Db,
    Effect.gen(function* () {
      const url = options.url ?? process.env.TEST_DATABASE_URL ?? "sqlite::memory:"
      const built = yield* Effect.acquireRelease(
        makeDbService({ writeUrl: url }),
        (h) => h.closeAll
      )
      const dbService = Db.of(built.api)

      if (options.schemaSql) {
        for (const stmt of options.schemaSql
          .split(/;\s*(?:\r?\n|$)/)
          .map((s) => s.trim())
          .filter(Boolean)) {
          yield* built.api.exec(stmt, [], { role: "write" })
        }
      }
      if (options.migrations && options.migrations.length > 0) {
        yield* Migrations.run(options.migrations).pipe(Effect.provideService(Db, dbService))
      }

      if (url !== "sqlite::memory:" && url !== ":memory:") {
        const beginSql = built.api.dialect === "sqlite" ? "BEGIN IMMEDIATE" : "BEGIN"
        yield* built.api.exec(beginSql, [], { role: "write" })
        yield* Effect.addFinalizer(() =>
          Effect.ignore(built.api.exec("ROLLBACK", [], { role: "write" }))
        )
      }

      return dbService
    })
  )
}

// ============================================================================
// 3. `QueueTest` & `QueueTestLayer`
// ============================================================================

export interface RecordedDispatchedJob {
  readonly id: JobId
  readonly jobName: string
  readonly queue: string
  readonly payload: unknown
  readonly unique: boolean
  readonly batchId?: string | undefined
  readonly batchName?: string | undefined
}

export interface QueueTestApi {
  readonly dispatchedJobs: () => Effect.Effect<ReadonlyArray<RecordedDispatchedJob>>
  readonly assertDispatched: <Payload = unknown>(
    jobOrName: JobDefinition<Payload, any, any> | string,
    predicate?: ((payload: Payload, meta: RecordedDispatchedJob) => boolean) | undefined
  ) => Effect.Effect<void, TestAssertionError>
  readonly assertNotDispatched: (
    jobOrName: JobDefinition<any, any, any> | string
  ) => Effect.Effect<void, TestAssertionError>
  readonly assertNothingDispatched: () => Effect.Effect<void, TestAssertionError>
  readonly assertBatchedJob: <Payload = unknown>(
    jobOrName: JobDefinition<Payload, any, any> | string,
    predicate?: ((payload: Payload, meta: RecordedDispatchedJob) => boolean) | undefined
  ) => Effect.Effect<void, TestAssertionError>
  readonly drainAll: () => Effect.Effect<number, QueueError>
  readonly clear: () => Effect.Effect<void>
}

export class QueueTest extends Context.Service<QueueTest, QueueTestApi>()(
  "@openagentsinc/effuse/testing/QueueTest"
) {}

export function makeQueueTestLayer(options?: {
  readonly executeImmediately?: boolean | undefined
}): Layer.Layer<Queue | QueueTest, QueueError | DbError> {
  return Layer.effectContext(
    Effect.gen(function* () {
      const recorded: Array<RecordedDispatchedJob> = []
      const pendingInMemory: Array<{
        readonly job: JobDefinition<any, any, never>
        readonly payload: unknown
      }> = []

      const underlying = yield* makeQueueService({
        config: { driver: "sync" }
      })

      const dbOpt = yield* Effect.serviceOption(Db)
      const db = Option.isSome(dbOpt) ? dbOpt.value : null
      const uniqueSet = new Set<string>()
      let seq = 0

      const recordAfterOptionalTx = (
        entry: RecordedDispatchedJob,
        jobDef: JobDefinition<any, any, any>,
        afterCommit: boolean
      ): Effect.Effect<void, QueueError> =>
        Effect.gen(function* () {
          const safeJob = jobDef as JobDefinition<any, any, never>
          const commitAction = Effect.gen(function* () {
            recorded.push(entry)
            if (options?.executeImmediately) {
              yield* Effect.ignore(safeJob.handle(entry.payload))
            } else {
              pendingInMemory.push({ job: safeJob, payload: entry.payload })
            }
          })
          if (afterCommit && db) {
            yield* db.observeTransaction((outcome) => {
              if (outcome === "committed") {
                return commitAction
              }
            })
          } else {
            yield* commitAction
          }
        })

      const fakeQueueApi: QueueApi = {
        ...underlying,
        driver: "sync",
        dispatch: <Payload>(
          job: JobDefinition<Payload, any, any>,
          payload: Payload,
          dispatchOpts?: DispatchJobOptions | undefined
        ) =>
          Effect.gen(function* () {
            const validated = yield* Schema.decodeUnknownEffect(job.schema)(payload).pipe(
              Effect.mapError(
                (cause) =>
                  new QueueError({
                    code: "validation_failed",
                    jobName: job.name,
                    message: `Invalid payload for "${job.name}": ${String(cause)}`,
                    cause
                  })
              )
            )
            seq += 1
            const id = `test_job_${seq}`
            yield* recordAfterOptionalTx(
              {
                id,
                jobName: job.name,
                queue: dispatchOpts?.queue ?? job.queue,
                payload: validated,
                unique: false
              },
              job,
              dispatchOpts?.afterCommit ?? job.afterCommit
            )
            return id
          }),

        dispatchUnique: <Payload>(
          job: JobDefinition<Payload, any, any>,
          payload: Payload,
          dispatchOpts?: DispatchJobOptions | undefined
        ) =>
          Effect.gen(function* () {
            const validated = yield* Schema.decodeUnknownEffect(job.schema)(payload).pipe(
              Effect.mapError(
                (cause) =>
                  new QueueError({
                    code: "validation_failed",
                    jobName: job.name,
                    message: `Invalid payload for "${job.name}": ${String(cause)}`,
                    cause
                  })
              )
            )
            const key =
              dispatchOpts?.uniqueKey ??
              (job.uniqueKey
                ? `${job.name}:${job.uniqueKey(validated)}`
                : `${job.name}:${JSON.stringify(validated)}`)
            if (uniqueSet.has(key)) {
              return Option.none<JobId>()
            }
            uniqueSet.add(key)
            seq += 1
            const id = `test_job_${seq}`
            yield* recordAfterOptionalTx(
              {
                id,
                jobName: job.name,
                queue: dispatchOpts?.queue ?? job.queue,
                payload: validated,
                unique: true
              },
              job,
              dispatchOpts?.afterCommit ?? job.afterCommit
            )
            return Option.some(id)
          }),

        chain: (steps: ReadonlyArray<BoundJobInvocation<any>>, hooks) =>
          Effect.gen(function* () {
            if (steps.length === 0) return null
            let firstId: string | null = null
            for (const s of steps) {
              seq += 1
              const id = `test_chain_job_${seq}`
              if (!firstId) firstId = id
              recorded.push({
                id,
                jobName: s.job.name,
                queue: s.queue ?? hooks?.queue ?? s.job.queue,
                payload: s.payload,
                unique: false
              })
              pendingInMemory.push({
                job: s.job as JobDefinition<any, any, never>,
                payload: s.payload
              })
            }
            return firstId
          }),

        batch: (batchOpts: DispatchBatchOptions) =>
          Effect.gen(function* () {
            seq += 1
            const batchId = `test_batch_${seq}`
            const batchName = batchOpts.name ?? batchId
            for (const item of batchOpts.jobs) {
              seq += 1
              recorded.push({
                id: `test_batch_job_${seq}`,
                jobName: item.job.name,
                queue: item.queue ?? batchOpts.queue ?? item.job.queue,
                payload: item.payload,
                unique: false,
                batchId,
                batchName
              })
              pendingInMemory.push({
                job: item.job as JobDefinition<any, any, never>,
                payload: item.payload
              })
            }
            const stats: BatchStats = {
              id: batchId,
              name: batchName,
              totalJobs: batchOpts.jobs.length,
              pendingJobs: 0,
              failedJobs: 0,
              cancelled: false
            }
            if (batchOpts.then) {
              const eff = batchOpts.then(stats)
              if (Effect.isEffect(eff)) yield* Effect.ignore(eff)
            }
            if (batchOpts.finally) {
              const eff = batchOpts.finally(stats)
              if (Effect.isEffect(eff)) yield* Effect.ignore(eff)
            }
            return stats
          })
      }

      const resolveJobName = (jobOrName: JobDefinition<any, any, any> | string): string =>
        typeof jobOrName === "string" ? jobOrName : jobOrName.name

      const testApi: QueueTestApi = {
        dispatchedJobs: () => Effect.sync(() => [...recorded]),
        assertDispatched: (jobOrName, predicate) =>
          Effect.gen(function* () {
            const target = resolveJobName(jobOrName)
            const matches = recorded.filter(
              (r) =>
                r.jobName === target &&
                (predicate ? predicate(r.payload as never, r) : true)
            )
            if (matches.length === 0) {
              return yield* new TestAssertionError({
                assertion: "QueueTest.assertDispatched",
                message: `Expected job "${target}" to be dispatched, but found ${recorded.filter((r) => r.jobName === target).length} matching record(s).`
              })
            }
          }),
        assertNotDispatched: (jobOrName) =>
          Effect.gen(function* () {
            const target = resolveJobName(jobOrName)
            const matches = recorded.filter((r) => r.jobName === target)
            if (matches.length > 0) {
              return yield* new TestAssertionError({
                assertion: "QueueTest.assertNotDispatched",
                message: `Expected job "${target}" NOT to be dispatched, but it was dispatched ${matches.length} time(s).`
              })
            }
          }),
        assertNothingDispatched: () =>
          Effect.gen(function* () {
            if (recorded.length > 0) {
              return yield* new TestAssertionError({
                assertion: "QueueTest.assertNothingDispatched",
                message: `Expected 0 dispatched jobs, found ${recorded.length}: [${recorded.map((r) => r.jobName).join(", ")}]`
              })
            }
          }),
        assertBatchedJob: (jobOrName, predicate) =>
          Effect.gen(function* () {
            const target = resolveJobName(jobOrName)
            const matches = recorded.filter(
              (r) =>
                r.batchId !== undefined &&
                r.jobName === target &&
                (predicate ? predicate(r.payload as never, r) : true)
            )
            if (matches.length === 0) {
              return yield* new TestAssertionError({
                assertion: "QueueTest.assertBatchedJob",
                message: `Expected batched job "${target}" to be dispatched in a batch, but none matched.`
              })
            }
          }),
        drainAll: () =>
          Effect.gen(function* () {
            let count = 0
            while (pendingInMemory.length > 0) {
              const item = pendingInMemory.shift()!
              yield* item.job.handle(item.payload).pipe(
                Effect.mapError(
                  (cause) =>
                    new QueueError({
                      code: "execution_failed",
                      jobName: item.job.name,
                      message: String(cause),
                      cause
                    })
                )
              )
              count += 1
            }
            return count
          }),
        clear: () =>
          Effect.sync(() => {
            recorded.length = 0
            pendingInMemory.length = 0
            uniqueSet.clear()
          })
      }

      return Context.empty().pipe(
        Context.add(Queue, Queue.of(fakeQueueApi)),
        Context.add(QueueTest, QueueTest.of(testApi))
      )
    })
  )
}

export const QueueTestLayer: Layer.Layer<Queue | QueueTest, QueueError | DbError> =
  makeQueueTestLayer()

// ============================================================================
// 4. `WorkflowTest` & `WorkflowTestLayer`
// ============================================================================

export interface WorkflowTablesInspection {
  readonly runs: ReadonlyArray<Record<string, unknown>>
  readonly steps: ReadonlyArray<Record<string, unknown>>
  readonly waits: ReadonlyArray<Record<string, unknown>>
  readonly tokens: ReadonlyArray<Record<string, unknown>>
  readonly inbox: ReadonlyArray<Record<string, unknown>>
}

export interface WorkflowTestApi {
  readonly advanceAllReady: () => Effect.Effect<number, WorkflowError>
  readonly inspectTables: () => Effect.Effect<WorkflowTablesInspection, DbError>
  readonly activeWorkerCount: () => number
}

export class WorkflowTest extends Context.Service<WorkflowTest, WorkflowTestApi>()(
  "@openagentsinc/effuse/testing/WorkflowTest"
) {}

export function makeWorkflowTestLayer(
  options: MakeWorkflowLayerOptions = {}
): Layer.Layer<WorkflowService | WorkflowTest, WorkflowError | DbError> {
  return Layer.effectContext(
    Effect.gen(function* () {
      const existingDbOpt = yield* Effect.serviceOption(Db)
      const dbApi = Option.isSome(existingDbOpt)
        ? existingDbOpt.value
        : (yield* Effect.acquireRelease(
            makeDbService({ writeUrl: "sqlite::memory:" }),
            (h) => h.closeAll
          )).api

      yield* createWorkflowTables(dbApi)
      const wfApi: WorkflowApi = yield* makeWorkflowService(options).pipe(
        Effect.provideService(Db, Db.of(dbApi))
      )

      const q = dbApi.quoteIdent
      const wfTestApi: WorkflowTestApi = {
        advanceAllReady: () => wfApi.advanceAllReady(),
        inspectTables: () =>
          Effect.gen(function* () {
            const runs = yield* dbApi.query(`SELECT * FROM ${q("workflow_runs")} ORDER BY ${q("id")} ASC`)
            const steps = yield* dbApi.query(
              `SELECT * FROM ${q("workflow_steps")} ORDER BY ${q("run_id")} ASC, ${q("step_index")} ASC`
            )
            const waits = yield* dbApi.query(`SELECT * FROM ${q("workflow_waits")} ORDER BY ${q("id")} ASC`)
            const tokens = yield* dbApi.query(
              `SELECT * FROM ${q("workflow_tokens")} ORDER BY ${q("token_id")} ASC`
            )
            const inbox = yield* dbApi.query(
              `SELECT * FROM ${q("workflow_inbox")} ORDER BY ${q("created_at")} ASC, ${q("id")} ASC`
            )
            return { runs, steps, waits, tokens, inbox }
          }),
        activeWorkerCount: () => wfApi.activeWorkerCount()
      }

      return Context.empty().pipe(
        Context.add(Workflow, WorkflowService.of(wfApi)),
        Context.add(WorkflowTest, WorkflowTest.of(wfTestApi))
      )
    })
  )
}

export const WorkflowTestLayer: Layer.Layer<
  WorkflowService | WorkflowTest,
  WorkflowError | DbError
> = makeWorkflowTestLayer()

// ============================================================================
// 5. `MailTest` & `MailTestLayer`
// ============================================================================

export interface MailTestApi {
  readonly sentMessages: () => Effect.Effect<ReadonlyArray<RenderedMailEnvelope>>
  readonly assertSent: <S extends Schema.Constraint = Schema.Constraint>(
    mailableOrName: MailableDefinition<S> | string,
    predicate?:
      | ((envelope: RenderedMailEnvelope & { readonly props: S["Type"] }) => boolean)
      | undefined
  ) => Effect.Effect<void, TestAssertionError>
  readonly assertNotSent: (
    mailableOrName: MailableDefinition<any> | string
  ) => Effect.Effect<void, TestAssertionError>
  readonly assertNothingSent: () => Effect.Effect<void, TestAssertionError>
  readonly clear: () => Effect.Effect<void>
}

export class MailTest extends Context.Service<MailTest, MailTestApi>()(
  "@openagentsinc/effuse/testing/MailTest"
) {}

export function makeMailTestLayer(): Layer.Layer<Mail | MailTest> {
  return Layer.effectContext(
    Effect.gen(function* () {
      const captured: Array<RenderedMailEnvelope> = []
      const mailCtx = yield* Layer.build(
        Mail.layer({
          mailer: "memory",
          transport: {
            mailer: "memory",
            deliver: (env) =>
              Effect.sync(() => {
                captured.push(env)
              })
          }
        })
      )
      const mailService = Context.get(mailCtx, Mail)

      const resolveName = (m: MailableDefinition<any> | string): string =>
        typeof m === "string" ? m : m.name

      const testApi: MailTestApi = {
        sentMessages: () => Effect.sync(() => [...captured]),
        assertSent: (mailableOrName, predicate) =>
          Effect.gen(function* () {
            const name = resolveName(mailableOrName)
            const matches = captured.filter(
              (env) =>
                env.mailable === name &&
                (predicate ? predicate(env as never) : true)
            )
            if (matches.length === 0) {
              return yield* new TestAssertionError({
                assertion: "MailTest.assertSent",
                message: `Expected mailable "${name}" to be sent, but found 0 matching message(s).`
              })
            }
          }),
        assertNotSent: (mailableOrName) =>
          Effect.gen(function* () {
            const name = resolveName(mailableOrName)
            const matches = captured.filter((env) => env.mailable === name)
            if (matches.length > 0) {
              return yield* new TestAssertionError({
                assertion: "MailTest.assertNotSent",
                message: `Expected mailable "${name}" NOT to be sent, but ${matches.length} message(s) were sent.`
              })
            }
          }),
        assertNothingSent: () =>
          Effect.gen(function* () {
            if (captured.length > 0) {
              return yield* new TestAssertionError({
                assertion: "MailTest.assertNothingSent",
                message: `Expected 0 sent emails, found ${captured.length}.`
              })
            }
          }),
        clear: () =>
          Effect.sync(() => {
            captured.length = 0
          })
      }

      return Context.empty().pipe(
        Context.add(Mail, mailService),
        Context.add(MailTest, MailTest.of(testApi))
      )
    })
  )
}

export const MailTestLayer: Layer.Layer<Mail | MailTest> = makeMailTestLayer()

// ============================================================================
// 6. `NotificationTest` & `NotificationTestLayer`
// ============================================================================

export interface RecordedSentNotification {
  readonly id: string
  readonly recipientId: string
  readonly notificationName: string
  readonly channels: ReadonlyArray<NotificationChannel>
  readonly payload: unknown
}

export interface NotificationTestApi {
  readonly sentNotifications: () => Effect.Effect<ReadonlyArray<RecordedSentNotification>>
  readonly assertSentTo: <Payload = unknown>(
    recipientOrId: { readonly id: string } | string,
    notificationOrName: NotificationDefinition<any, any> | string,
    predicate?: ((payload: Payload, record: RecordedSentNotification) => boolean) | undefined
  ) => Effect.Effect<void, TestAssertionError>
  readonly assertNothingSent: () => Effect.Effect<void, TestAssertionError>
  readonly clear: () => Effect.Effect<void>
}

export class NotificationTest extends Context.Service<NotificationTest, NotificationTestApi>()(
  "@openagentsinc/effuse/testing/NotificationTest"
) {}

export function makeNotificationTestLayer(): Layer.Layer<Notifications | NotificationTest> {
  return Layer.effectContext(
    Effect.gen(function* () {
      const recorded: Array<RecordedSentNotification> = []
      const mailLayer = Mail.memoryLayer()
      const baseCtx = yield* Layer.build(
        Notifications.layer({ appKey: "effuse-notification-test-key-32bytes" }).pipe(
          Layer.provide(mailLayer)
        )
      )
      const underlying = Context.get(baseCtx, Notifications)

      const wrappedNotifications: NotificationsApi = {
        ...underlying,
        send: (recipient, notification, payload) =>
          Effect.map(underlying.send(recipient, notification, payload), (res) => {
            recorded.push({
              id: res.id,
              recipientId: recipient.id,
              notificationName: notification.name,
              channels: res.channels,
              payload
            })
            return res
          })
      }

      const testApi: NotificationTestApi = {
        sentNotifications: () => Effect.sync(() => [...recorded]),
        assertSentTo: (recipientOrId, notificationOrName, predicate) =>
          Effect.gen(function* () {
            const recId = typeof recipientOrId === "string" ? recipientOrId : recipientOrId.id
            const notifName =
              typeof notificationOrName === "string"
                ? notificationOrName
                : notificationOrName.name
            const matches = recorded.filter(
              (r) =>
                r.recipientId === recId &&
                r.notificationName === notifName &&
                (predicate ? predicate(r.payload as never, r) : true)
            )
            if (matches.length === 0) {
              return yield* new TestAssertionError({
                assertion: "NotificationTest.assertSentTo",
                message: `Expected notification "${notifName}" to be sent to "${recId}", found 0 matches.`
              })
            }
          }),
        assertNothingSent: () =>
          Effect.gen(function* () {
            if (recorded.length > 0) {
              return yield* new TestAssertionError({
                assertion: "NotificationTest.assertNothingSent",
                message: `Expected 0 notifications sent, found ${recorded.length}.`
              })
            }
          }),
        clear: () =>
          Effect.sync(() => {
            recorded.length = 0
          })
      }

      return Context.empty().pipe(
        Context.add(Notifications, Notifications.of(wrappedNotifications)),
        Context.add(NotificationTest, NotificationTest.of(testApi))
      )
    })
  )
}

export const NotificationTestLayer: Layer.Layer<Notifications | NotificationTest> =
  makeNotificationTestLayer()

// ============================================================================
// 7. `StorageTest`, `CacheTest`, `EventTest`, `BroadcastTest` Layers
// ============================================================================

export function makeStorageTestLayer(): Layer.Layer<Storage> {
  return Storage.memoryDiskLayer()
}

export const StorageTestLayer: Layer.Layer<Storage> = makeStorageTestLayer()

export function makeCacheTestLayer(): Layer.Layer<Cache> {
  return Cache.memoryLayer()
}

export const CacheTestLayer: Layer.Layer<Cache> = makeCacheTestLayer()

export interface RecordedDispatchedEvent {
  readonly eventName: string
  readonly payload: unknown
}

export interface EventTestApi {
  readonly dispatchedEvents: () => Effect.Effect<ReadonlyArray<RecordedDispatchedEvent>>
  readonly assertDispatched: {
    <S extends Schema.Constraint>(
      event: EventDefinition<S>,
      predicate?: ((payload: S["Type"]) => boolean) | undefined
    ): Effect.Effect<void, TestAssertionError>
    <Payload = unknown>(
      eventName: string,
      predicate?: ((payload: Payload) => boolean) | undefined
    ): Effect.Effect<void, TestAssertionError>
  }
  readonly assertNothingDispatched: () => Effect.Effect<void, TestAssertionError>
  readonly clear: () => Effect.Effect<void>
}

export class EventTest extends Context.Service<EventTest, EventTestApi>()(
  "@openagentsinc/effuse/testing/EventTest"
) {}

export function makeEventTestLayer(options?: {
  readonly listeners?: ReadonlyArray<AnyListenerDefinition> | undefined
}): Layer.Layer<Events | EventTest> {
  return Layer.effectContext(
    Effect.gen(function* () {
      const recorded: Array<RecordedDispatchedEvent> = []
      const baseCtx = yield* Layer.build(Events.layer({ listeners: options?.listeners }))
      const underlying = Context.get(baseCtx, Events)

      const wrapped = Events.of({
        ...underlying,
        dispatch: (eventDef, payload) =>
          Effect.tap(underlying.dispatch(eventDef, payload), () =>
            Effect.sync(() => {
              recorded.push({ eventName: eventDef.name, payload })
            })
          )
      })

      const testApi: EventTestApi = {
        dispatchedEvents: () => Effect.sync(() => [...recorded]),
        assertDispatched: <Payload = unknown>(
          eventOrName: EventDefinition<any> | string,
          predicate?: ((payload: Payload) => boolean) | undefined
        ) =>
          Effect.gen(function* () {
            const target = typeof eventOrName === "string" ? eventOrName : eventOrName.name
            const matches = recorded.filter(
              (e) =>
                e.eventName === target &&
                (predicate ? predicate(e.payload as never) : true)
            )
            if (matches.length === 0) {
              return yield* new TestAssertionError({
                assertion: "EventTest.assertDispatched",
                message: `Expected event "${target}" to be dispatched, found 0 matches.`
              })
            }
          }),
        assertNothingDispatched: () =>
          Effect.gen(function* () {
            if (recorded.length > 0) {
              return yield* new TestAssertionError({
                assertion: "EventTest.assertNothingDispatched",
                message: `Expected 0 dispatched events, found ${recorded.length}.`
              })
            }
          }),
        clear: () =>
          Effect.sync(() => {
            recorded.length = 0
          })
      }

      return Context.empty().pipe(
        Context.add(Events, wrapped),
        Context.add(EventTest, EventTest.of(testApi))
      )
    })
  )
}

export const EventTestLayer: Layer.Layer<Events | EventTest> = makeEventTestLayer()

export interface BroadcastTestApi {
  readonly publishedEnvelopes: () => Effect.Effect<ReadonlyArray<BroadcastEnvelope<unknown>>>
  readonly assertBroadcast: <Payload = unknown>(
    channel: string,
    event: string,
    predicate?: ((payload: Payload) => boolean) | undefined
  ) => Effect.Effect<void, TestAssertionError>
  readonly assertNothingBroadcast: () => Effect.Effect<void, TestAssertionError>
  readonly clear: () => Effect.Effect<void>
}

export class BroadcastTest extends Context.Service<BroadcastTest, BroadcastTestApi>()(
  "@openagentsinc/effuse/testing/BroadcastTest"
) {}

export function makeBroadcastTestLayer(options?: {
  readonly registry?: ChannelRegistry | undefined
}): Layer.Layer<Broadcast | BroadcastTest> {
  return Layer.effectContext(
    Effect.sync(() => {
      const published: Array<BroadcastEnvelope<unknown>> = []
      const registry = options?.registry ?? createChannelRegistry()
      const hub = createBroadcastHub({ registry })

      const wrappedHub: BroadcastHub = {
        ...hub,
        broadcast: <Payload = unknown>(bcast: {
          readonly channel: string
          readonly event: string
          readonly payload: Payload
          readonly exceptSocketId?: string | undefined
        }): Effect.Effect<BroadcastDeliveryReceipt, any> =>
          Effect.tap(hub.broadcast(bcast), () =>
            Effect.sync(() => {
              published.push({
                channel: bcast.channel,
                event: bcast.event,
                payload: bcast.payload,
                sentAtIso: new Date().toISOString()
              })
            })
          )
      }

      const testApi: BroadcastTestApi = {
        publishedEnvelopes: () => Effect.sync(() => [...published]),
        assertBroadcast: (channel, event, predicate) =>
          Effect.gen(function* () {
            const matches = published.filter(
              (m) =>
                m.channel === channel &&
                m.event === event &&
                (predicate ? predicate(m.payload as never) : true)
            )
            if (matches.length === 0) {
              return yield* new TestAssertionError({
                assertion: "BroadcastTest.assertBroadcast",
                message: `Expected event "${event}" on channel "${channel}", found 0 matching broadcasts.`
              })
            }
          }),
        assertNothingBroadcast: () =>
          Effect.gen(function* () {
            if (published.length > 0) {
              return yield* new TestAssertionError({
                assertion: "BroadcastTest.assertNothingBroadcast",
                message: `Expected 0 broadcasts, found ${published.length}.`
              })
            }
          }),
        clear: () =>
          Effect.sync(() => {
            published.length = 0
          })
      }

      return Context.empty().pipe(
        Context.add(Broadcast, Broadcast.of(wrappedHub)),
        Context.add(BroadcastTest, BroadcastTest.of(testApi))
      )
    })
  )
}

export const BroadcastTestLayer: Layer.Layer<Broadcast | BroadcastTest> = makeBroadcastTestLayer()

// ============================================================================
// 8. `HttpClientTest` & `HttpClientTestLayer`
// ============================================================================

export interface RecordedOutboundHttpRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
}

export type HttpStubMatcher =
  | string
  | RegExp
  | ((req: RecordedOutboundHttpRequest) => boolean)

export interface HttpStubResponseSpec {
  readonly status?: number | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly json?: unknown
  readonly text?: string | undefined
  readonly body?: Uint8Array | undefined
  readonly transportErrorMessage?: string | undefined
}

export interface HttpClientTestApi {
  readonly stubResponse: (
    matcher: HttpStubMatcher,
    response:
      | HttpStubResponseSpec
      | ((req: RecordedOutboundHttpRequest) => HttpStubResponseSpec)
  ) => Effect.Effect<void>
  readonly requests: () => Effect.Effect<ReadonlyArray<RecordedOutboundHttpRequest>>
  readonly assertRequested: (
    matcher: HttpStubMatcher,
    expectedCountOrPredicate?:
      | number
      | ((req: RecordedOutboundHttpRequest) => boolean)
      | undefined
  ) => Effect.Effect<void, TestAssertionError>
  readonly assertNothingRequested: () => Effect.Effect<void, TestAssertionError>
  readonly clear: () => Effect.Effect<void>
}

export class HttpClientTest extends Context.Service<HttpClientTest, HttpClientTestApi>()(
  "@openagentsinc/effuse/testing/HttpClientTest"
) {}

function matchesHttpStub(
  matcher: HttpStubMatcher,
  req: RecordedOutboundHttpRequest
): boolean {
  if (typeof matcher === "string") {
    return req.url === matcher || req.url.startsWith(matcher)
  }
  if (matcher instanceof RegExp) {
    return matcher.test(req.url)
  }
  return matcher(req)
}

export function makeHttpClientTestLayer(
  initialStubs?: ReadonlyArray<{
    readonly matcher: HttpStubMatcher
    readonly response:
      | HttpStubResponseSpec
      | ((req: RecordedOutboundHttpRequest) => HttpStubResponseSpec)
  }>
): Layer.Layer<HttpClient.HttpClient | HttpClientTest> {
  return Layer.effectContext(
    Effect.sync(() => {
      const stubs: Array<{
        readonly matcher: HttpStubMatcher
        readonly response:
          | HttpStubResponseSpec
          | ((req: RecordedOutboundHttpRequest) => HttpStubResponseSpec)
      }> = [...(initialStubs ?? [])]
      const recorded: Array<RecordedOutboundHttpRequest> = []

      const httpClient = HttpClient.make(
        (request: HttpClientRequest.HttpClientRequest, url: URL) =>
          Effect.gen(function* () {
            const hdrs: Record<string, string> = {}
            for (const [k, v] of Object.entries(request.headers)) {
              if (typeof v === "string") hdrs[k.toLowerCase()] = v
            }
            const rec: RecordedOutboundHttpRequest = {
              method: request.method,
              url: url.toString(),
              headers: hdrs
            }
            recorded.push(rec)

            const matched = [...stubs].reverse().find((s) => matchesHttpStub(s.matcher, rec))
            if (!matched) {
              return yield* new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  description: `Unstubbed outbound HTTP request blocked by HttpClientTestLayer: ${rec.method} ${rec.url}`
                })
              })
            }

            const spec =
              typeof matched.response === "function" ? matched.response(rec) : matched.response
            if (spec.transportErrorMessage) {
              return yield* new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  description: spec.transportErrorMessage
                })
              })
            }

            const respHeaders = new Headers(spec.headers ?? {})
            let webBody: BodyInit | null = null
            if (spec.body !== undefined) {
              webBody = Buffer.from(spec.body)
            } else if (spec.json !== undefined) {
              if (!respHeaders.has("content-type")) {
                respHeaders.set("content-type", "application/json; charset=utf-8")
              }
              webBody = JSON.stringify(spec.json)
            } else if (spec.text !== undefined) {
              webBody = spec.text
            }

            const webResponse = new Response(webBody, {
              status: spec.status ?? 200,
              headers: respHeaders
            })
            return HttpClientResponse.fromWeb(request, webResponse)
          })
      )

      const testApi: HttpClientTestApi = {
        stubResponse: (matcher, response) =>
          Effect.sync(() => {
            stubs.push({ matcher, response })
          }),
        requests: () => Effect.sync(() => [...recorded]),
        assertRequested: (matcher, expectedCountOrPredicate) =>
          Effect.gen(function* () {
            const matches = recorded.filter(
              (r) =>
                matchesHttpStub(matcher, r) &&
                (typeof expectedCountOrPredicate === "function"
                  ? expectedCountOrPredicate(r)
                  : true)
            )
            if (typeof expectedCountOrPredicate === "number") {
              if (matches.length !== expectedCountOrPredicate) {
                return yield* new TestAssertionError({
                  assertion: "HttpClientTest.assertRequested",
                  message: `Expected ${expectedCountOrPredicate} HTTP request(s) matching ${String(matcher)}, observed ${matches.length}.`
                })
              }
              return
            }
            if (matches.length === 0) {
              return yield* new TestAssertionError({
                assertion: "HttpClientTest.assertRequested",
                message: `Expected outbound HTTP request matching ${String(matcher)}, but 0 matched (total=${recorded.length}).`
              })
            }
          }),
        assertNothingRequested: () =>
          Effect.gen(function* () {
            if (recorded.length > 0) {
              return yield* new TestAssertionError({
                assertion: "HttpClientTest.assertNothingRequested",
                message: `Expected 0 outbound HTTP requests, observed ${recorded.length}.`
              })
            }
          }),
        clear: () =>
          Effect.sync(() => {
            stubs.length = 0
            recorded.length = 0
          })
      }

      return Context.empty().pipe(
        Context.add(HttpClient.HttpClient, httpClient),
        Context.add(HttpClientTest, HttpClientTest.of(testApi))
      )
    })
  )
}

export const HttpClientTestLayer: Layer.Layer<HttpClient.HttpClient | HttpClientTest> =
  makeHttpClientTestLayer()
