/**
 * Schema-Validated `Queue` Service (`sync`, `database`, `redis`, `sqs`),
 * Delayed Jobs, Retries/Backoffs, `afterCommit`, Chains, Batches, Atomic
 * `unique` / `uniqueFor` -> `Option<JobId>`, and Graceful Worker Drain (`#15086`).
 */
import { randomUUID } from "node:crypto"
import { Clock, Context, Deferred, Duration, Effect, Exit, Layer, Option, Schema } from "effect"
import { Db, type DbError } from "./db.js"
import {
  type AwsCredentialsProvider,
  type AwsSigV4Error,
  SqsSigV4Client
} from "./drivers/awsSigV4.js"
import type { RedisWireClient, RedisWireError } from "./drivers/redisWire.js"

export type JobId = string

export class QueueError extends Schema.TaggedError<QueueError>()(
  "QueueError",
  {
    code: Schema.Literals([
      "validation_failed",
      "unknown_job",
      "driver_error",
      "execution_failed",
      "shutdown_timeout"
    ]),
    jobName: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export type BackoffStrategy =
  | Duration.Input
  | ReadonlyArray<Duration.Input>
  | ((attempt: number) => Duration.Input)

export interface JobDefinitionOptions<S extends Schema.Codec<any, any, never, never>, E = unknown, R = never> {
  readonly name: string
  readonly queue?: string | undefined
  readonly tries?: number | undefined
  readonly backoff?: BackoffStrategy | undefined
  readonly timeout?: Duration.Input | undefined
  readonly afterCommit?: boolean | undefined
  readonly unique?: boolean | undefined
  readonly uniqueKey?: ((payload: Schema.Schema.Type<S>) => string) | undefined
  readonly uniqueFor?: Duration.Input | undefined
  readonly schema: S
  readonly handle: (payload: Schema.Schema.Type<S>) => Effect.Effect<void, E, R>
}

export interface BoundJobInvocation<Payload = unknown> {
  readonly job: JobDefinition<any, any, any>
  readonly payload: Payload
  readonly queue?: string | undefined
  readonly delay?: Duration.Input | undefined
}

export interface JobDefinition<Payload = any, E = any, R = any> {
  readonly name: string
  readonly queue: string
  readonly tries: number
  readonly backoff: BackoffStrategy | undefined
  readonly timeout: Duration.Input | undefined
  readonly afterCommit: boolean
  readonly unique: boolean
  readonly uniqueKey: ((payload: Payload) => string) | undefined
  readonly uniqueFor: Duration.Input | undefined
  readonly schema: Schema.Codec<Payload, any, never, never>
  readonly handle: (payload: Payload) => Effect.Effect<void, E, R>
  readonly make: (
    payload: Payload,
    options?: { readonly queue?: string | undefined; readonly delay?: Duration.Input | undefined }
  ) => BoundJobInvocation<Payload>
}

export const Job = {
  define<S extends Schema.Codec<any, any, never, never>, E = never, R = never>(
    options: JobDefinitionOptions<S, E, R>
  ): JobDefinition<Schema.Schema.Type<S>, E, R> {
    type Payload = Schema.Schema.Type<S>
    const def: JobDefinition<Payload, E, R> = {
      name: options.name,
      queue: options.queue ?? "default",
      tries: Math.max(1, options.tries ?? 3),
      backoff: options.backoff,
      timeout: options.timeout,
      afterCommit: options.afterCommit ?? false,
      unique: options.unique ?? options.uniqueKey !== undefined,
      uniqueKey: options.uniqueKey,
      uniqueFor: options.uniqueFor,
      schema: options.schema,
      handle: options.handle,
      make: (payload, makeOpts) => ({
        job: def,
        payload,
        ...(makeOpts?.queue !== undefined ? { queue: makeOpts.queue } : {}),
        ...(makeOpts?.delay !== undefined ? { delay: makeOpts.delay } : {})
      })
    }
    return def
  }
} as const

export interface DispatchJobOptions {
  readonly queue?: string | undefined
  readonly delay?: Duration.Input | undefined
  readonly afterCommit?: boolean | undefined
  readonly uniqueKey?: string | undefined
  readonly uniqueFor?: Duration.Input | undefined
}

export interface BatchStats {
  readonly id: string
  readonly name: string
  readonly totalJobs: number
  readonly pendingJobs: number
  readonly failedJobs: number
  readonly cancelled: boolean
}

export interface DispatchBatchOptions {
  readonly name?: string | undefined
  readonly queue?: string | undefined
  readonly allowFailures?: boolean | undefined
  readonly jobs: ReadonlyArray<BoundJobInvocation<any>>
  readonly then?: ((batch: BatchStats) => Effect.Effect<void> | void) | undefined
  readonly catch?: ((batch: BatchStats, error: unknown) => Effect.Effect<void> | void) | undefined
  readonly finally?: ((batch: BatchStats) => Effect.Effect<void> | void) | undefined
}

export interface ChainHooks {
  readonly queue?: string | undefined
  readonly catch?: ((error: unknown) => Effect.Effect<void> | void) | undefined
}

export interface QueueWorkerHandle {
  readonly shutdown: (timeoutMs?: number | undefined) => Effect.Effect<void, QueueError>
  readonly processedCount: () => number
  readonly isDraining: () => boolean
}

export interface QueueApi {
  readonly driver: "sync" | "database" | "redis" | "sqs"
  readonly registerJob: (job: JobDefinition<any, any, any>) => void
  readonly dispatch: <Payload>(
    job: JobDefinition<Payload, any, any>,
    payload: Payload,
    options?: DispatchJobOptions | undefined
  ) => Effect.Effect<JobId, QueueError>
  readonly dispatchUnique: <Payload>(
    job: JobDefinition<Payload, any, any>,
    payload: Payload,
    options?: DispatchJobOptions | undefined
  ) => Effect.Effect<Option.Option<JobId>, QueueError>
  readonly chain: (
    steps: ReadonlyArray<BoundJobInvocation<any>>,
    hooks?: ChainHooks | undefined
  ) => Effect.Effect<JobId | null, QueueError>
  readonly batch: (options: DispatchBatchOptions) => Effect.Effect<BatchStats, QueueError>
  readonly getBatch: (batchId: string) => Effect.Effect<BatchStats | null, QueueError>
  readonly workOnce: (options?: {
    readonly queue?: string | undefined
  }) => Effect.Effect<{ readonly processed: boolean; readonly jobId?: JobId | undefined }, QueueError>
  readonly workUntilEmpty: (options?: {
    readonly queue?: string | undefined
    readonly maxJobs?: number | undefined
  }) => Effect.Effect<number, QueueError>
  readonly startWorker: (options?: {
    readonly queue?: string | undefined
    readonly pollIntervalMs?: number | undefined
    readonly shutdownTimeoutMs?: number | undefined
  }) => Effect.Effect<QueueWorkerHandle>
}

export class Queue extends Context.Service<Queue, QueueApi>()(
  "@openagentsinc/coalesce/server/Queue"
) {}

interface SerializedChainStep {
  readonly jobName: string
  readonly queue: string
  readonly payloadJson: string
}

interface StoredJobEnvelope {
  readonly id: JobId
  readonly jobName: string
  readonly queue: string
  readonly payloadJson: string
  readonly attempts: number
  readonly maxTries: number
  readonly availableAtMs: number
  readonly createdAtMs: number
  readonly uniqueLockKey?: string | undefined
  readonly releaseUniqueOnFinish?: boolean | undefined
  readonly chainId?: string | undefined
  readonly chainRemaining?: ReadonlyArray<SerializedChainStep> | undefined
  readonly batchId?: string | undefined
}

function durationToMs(input: Duration.Input | undefined, fallbackMs = 0): number {
  if (input === undefined) return fallbackMs
  return Math.max(0, Math.trunc(Duration.toMillis(Duration.fromInputUnsafe(input))))
}

function computeBackoffDelayMs(strategy: BackoffStrategy | undefined, attempt1Based: number): number {
  if (strategy === undefined) {
    // Exponential default: 1s, 2s, 4s...
    return Math.min(60_000, 1_000 * Math.pow(2, Math.max(0, attempt1Based - 1)))
  }
  if (typeof strategy === "function") {
    return durationToMs(strategy(attempt1Based), 1_000)
  }
  if (Array.isArray(strategy)) {
    if (strategy.length === 0) return 1_000
    const chosen = strategy[Math.min(attempt1Based - 1, strategy.length - 1)]
    return durationToMs(chosen, 1_000)
  }
  return durationToMs(strategy as Duration.Input, 1_000)
}

export function createQueueDatabaseTables(db: Db["Service"]): Effect.Effect<void, DbError> {
  const q = db.quoteIdent
  const suffix = db.dialect === "mysql" ? " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4" : ""
  return Effect.gen(function* () {
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${q("coalesce_jobs")} (
        ${q("id")} VARCHAR(191) PRIMARY KEY,
        ${q("queue")} VARCHAR(128) NOT NULL,
        ${q("job_name")} VARCHAR(191) NOT NULL,
        ${q("envelope_json")} TEXT NOT NULL,
        ${q("attempts")} INTEGER NOT NULL DEFAULT 0,
        ${q("available_at_ms")} BIGINT NOT NULL,
        ${q("reserved_at_ms")} BIGINT,
        ${q("created_at_ms")} BIGINT NOT NULL
      )${suffix}`,
      [],
      { role: "write" }
    )
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${q("coalesce_failed_jobs")} (
        ${q("id")} VARCHAR(191) PRIMARY KEY,
        ${q("queue")} VARCHAR(128) NOT NULL,
        ${q("job_name")} VARCHAR(191) NOT NULL,
        ${q("envelope_json")} TEXT NOT NULL,
        ${q("error_message")} TEXT NOT NULL,
        ${q("failed_at_ms")} BIGINT NOT NULL
      )${suffix}`,
      [],
      { role: "write" }
    )
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${q("coalesce_job_batches")} (
        ${q("id")} VARCHAR(191) PRIMARY KEY,
        ${q("name")} VARCHAR(191) NOT NULL,
        ${q("total_jobs")} INTEGER NOT NULL,
        ${q("pending_jobs")} INTEGER NOT NULL,
        ${q("failed_jobs")} INTEGER NOT NULL,
        ${q("cancelled")} INTEGER NOT NULL DEFAULT 0,
        ${q("created_at_ms")} BIGINT NOT NULL
      )${suffix}`,
      [],
      { role: "write" }
    )
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${q("coalesce_job_unique_locks")} (
        ${q("lock_key")} VARCHAR(191) PRIMARY KEY,
        ${q("job_id")} VARCHAR(191) NOT NULL,
        ${q("expires_at_ms")} BIGINT NOT NULL
      )${suffix}`,
      [],
      { role: "write" }
    )
  })
}

export type QueueDriverConfig =
  | { readonly driver: "sync" }
  | { readonly driver: "database" }
  | {
      readonly driver: "redis"
      readonly redis: RedisWireClient
      readonly keyPrefix?: string | undefined
    }
  | {
      readonly driver: "sqs"
      readonly endpoint: string
      readonly queueName?: string | undefined
      readonly queueUrl?: string | undefined
      readonly region?: string | undefined
      readonly credentials: AwsCredentialsProvider
      readonly fetchImpl?: typeof fetch | undefined
    }

export interface MakeQueueLayerOptions {
  readonly config: QueueDriverConfig
  readonly jobs?: ReadonlyArray<JobDefinition<any, any, any>> | undefined
  readonly handlerContext?: Context.Context<any> | undefined
}

interface BatchCallbackRecord {
  stats: BatchStats
  readonly allowFailures: boolean
  readonly onThen?: ((batch: BatchStats) => Effect.Effect<void> | void) | undefined
  readonly onCatch?: ((batch: BatchStats, error: unknown) => Effect.Effect<void> | void) | undefined
  readonly onFinally?: ((batch: BatchStats) => Effect.Effect<void> | void) | undefined
  catchFired: boolean
  finallyFired: boolean
}

export function makeQueueService(
  options: MakeQueueLayerOptions
): Effect.Effect<QueueApi, QueueError | DbError, never> {
  return Effect.gen(function* () {
    const maybeDbOpt = yield* Effect.serviceOption(Db)
    const db = Option.isSome(maybeDbOpt) ? maybeDbOpt.value : null

    if (options.config.driver === "database") {
      if (!db) {
        return yield* new QueueError({
          code: "driver_error",
          message: "Queue database driver requires the Db service in context."
        })
      }
      yield* createQueueDatabaseTables(db)
    }

    const sqsState =
      options.config.driver === "sqs"
        ? {
            client: new SqsSigV4Client({
              endpoint: options.config.endpoint,
              region: options.config.region,
              credentials: options.config.credentials,
              fetchImpl: options.config.fetchImpl
            }),
            queueName: options.config.queueName ?? "coalesce-default",
            resolvedQueueUrls: new Map<string, string>(
              options.config.queueUrl
                ? [[options.config.queueName ?? "default", options.config.queueUrl]]
                : []
            )
          }
        : null

    const registry = new Map<string, JobDefinition<any, any, any>>()
    for (const j of options.jobs ?? []) {
      registry.set(j.name, j)
    }

    const memoryUniqueLocks = new Map<string, number>() // key -> expiresAtMs
    const chainCatchCallbacks = new Map<
      string,
      (error: unknown) => Effect.Effect<void> | void
    >()
    const batchRecords = new Map<string, BatchCallbackRecord>()

    const mapDriverErr = (cause: DbError | RedisWireError | AwsSigV4Error | unknown): QueueError =>
      cause instanceof QueueError
        ? cause
        : new QueueError({
            code: "driver_error",
            message: cause instanceof Error ? cause.message : String(cause),
            cause
          })

    const acquireUniqueLock = (
      lockKey: string,
      jobId: string,
      ttlMs: number,
      nowMs: number
    ): Effect.Effect<boolean, QueueError> =>
      Effect.gen(function* () {
        const expiresAtMs = nowMs + Math.max(1, ttlMs)
        if (options.config.driver === "redis") {
          const prefix = options.config.keyPrefix ?? "coalesce"
          return yield* options.config.redis
            .setNxPx(`${prefix}:unique:${lockKey}`, jobId, ttlMs)
            .pipe(Effect.mapError(mapDriverErr))
        }
        if (options.config.driver === "database" && db) {
          const q = db.quoteIdent
          const tbl = q("coalesce_job_unique_locks")
          yield* db
            .exec(`DELETE FROM ${tbl} WHERE ${q("expires_at_ms")} <= ?`, [nowMs], {
              role: "write"
            })
            .pipe(Effect.mapError(mapDriverErr))
          const insertSql =
            db.dialect === "mysql"
              ? `INSERT IGNORE INTO ${tbl} (${q("lock_key")}, ${q("job_id")}, ${q("expires_at_ms")}) VALUES (?, ?, ?)`
              : `INSERT INTO ${tbl} (${q("lock_key")}, ${q("job_id")}, ${q("expires_at_ms")}) VALUES (?, ?, ?) ON CONFLICT (${q("lock_key")}) DO NOTHING`
          const res = yield* db
            .exec(insertSql, [lockKey, jobId, expiresAtMs], { role: "write" })
            .pipe(Effect.mapError(mapDriverErr))
          return res.rowCount > 0
        }
        const existingExp = memoryUniqueLocks.get(lockKey)
        if (existingExp !== undefined && existingExp > nowMs) {
          return false
        }
        memoryUniqueLocks.set(lockKey, expiresAtMs)
        return true
      })

    const releaseUniqueLock = (lockKey: string, jobId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (options.config.driver === "redis") {
          const prefix = options.config.keyPrefix ?? "coalesce"
          yield* Effect.ignore(
            options.config.redis.releaseLockIfOwner(`${prefix}:unique:${lockKey}`, jobId)
          )
          return
        }
        if (options.config.driver === "database" && db) {
          const q = db.quoteIdent
          yield* Effect.ignore(
            db.exec(
              `DELETE FROM ${q("coalesce_job_unique_locks")} WHERE ${q("lock_key")} = ? AND ${q("job_id")} = ?`,
              [lockKey, jobId],
              { role: "write" }
            )
          )
          return
        }
        memoryUniqueLocks.delete(lockKey)
      })

    const resolveSqsQueueUrl = (queueName: string): Effect.Effect<string, QueueError> =>
      Effect.gen(function* () {
        if (!sqsState) {
          return yield* new QueueError({ code: "driver_error", message: "SQS driver not configured." })
        }
        const cached = sqsState.resolvedQueueUrls.get(queueName)
        if (cached) return cached
        const physicalName =
          queueName === "default" ? sqsState.queueName : `${sqsState.queueName}-${queueName}`
        const createdUrl = yield* sqsState.client
          .createQueue(physicalName)
          .pipe(Effect.mapError(mapDriverErr))
        sqsState.resolvedQueueUrls.set(queueName, createdUrl)
        return createdUrl
      })

    const persistEnvelopeToDriver = (envelope: StoredJobEnvelope): Effect.Effect<void, QueueError> =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        const serialized = JSON.stringify(envelope)

        if (options.config.driver === "sync") {
          yield* executeEnvelopeWithRetries(envelope)
          return
        }

        if (options.config.driver === "database" && db) {
          const q = db.quoteIdent
          yield* db
            .exec(
              `INSERT INTO ${q("coalesce_jobs")} (${q("id")}, ${q("queue")}, ${q("job_name")}, ${q("envelope_json")}, ${q("attempts")}, ${q("available_at_ms")}, ${q("reserved_at_ms")}, ${q("created_at_ms")}) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
              [
                envelope.id,
                envelope.queue,
                envelope.jobName,
                serialized,
                envelope.attempts,
                envelope.availableAtMs,
                envelope.createdAtMs
              ],
              { role: "write" }
            )
            .pipe(Effect.mapError(mapDriverErr))
          return
        }

        if (options.config.driver === "redis") {
          const prefix = options.config.keyPrefix ?? "coalesce"
          if (envelope.availableAtMs > nowMs) {
            yield* options.config.redis
              .zadd(
                `${prefix}:queue:${envelope.queue}:delayed`,
                envelope.availableAtMs,
                serialized
              )
              .pipe(Effect.mapError(mapDriverErr))
          } else {
            yield* options.config.redis
              .rpush(`${prefix}:queue:${envelope.queue}:ready`, serialized)
              .pipe(Effect.mapError(mapDriverErr))
          }
          return
        }

        if (options.config.driver === "sqs" && sqsState) {
          const qUrl = yield* resolveSqsQueueUrl(envelope.queue)
          const delaySec = Math.max(0, Math.ceil((envelope.availableAtMs - nowMs) / 1_000))
          yield* sqsState.client
            .sendMessage(qUrl, serialized, delaySec > 0 ? { delaySeconds: delaySec } : undefined)
            .pipe(Effect.mapError(mapDriverErr))
        }
      })

    const settleBatchJobOutcome = (
      batchId: string,
      succeeded: boolean,
      failureCause?: unknown
    ): Effect.Effect<void, QueueError> =>
      Effect.gen(function* () {
        const rec = batchRecords.get(batchId)
        if (!rec) return
        const nextPending = Math.max(0, rec.stats.pendingJobs - 1)
        const nextFailed = succeeded ? rec.stats.failedJobs : rec.stats.failedJobs + 1
        const nextCancelled =
          rec.stats.cancelled || (!succeeded && !rec.allowFailures)

        rec.stats = {
          ...rec.stats,
          pendingJobs: nextPending,
          failedJobs: nextFailed,
          cancelled: nextCancelled
        }

        if (options.config.driver === "database" && db) {
          const q = db.quoteIdent
          yield* Effect.ignore(
            db.exec(
              `UPDATE ${q("coalesce_job_batches")} SET ${q("pending_jobs")} = ?, ${q("failed_jobs")} = ?, ${q("cancelled")} = ? WHERE ${q("id")} = ?`,
              [nextPending, nextFailed, nextCancelled ? 1 : 0, batchId],
              { role: "write" }
            )
          )
        }

        if (!succeeded && !rec.catchFired) {
          rec.catchFired = true
          if (rec.onCatch) {
            const eff = rec.onCatch(rec.stats, failureCause)
            if (Effect.isEffect(eff)) yield* Effect.ignore(eff)
          }
        }

        if (nextPending === 0 && !rec.finallyFired) {
          rec.finallyFired = true
          if (nextFailed === 0 || rec.allowFailures) {
            if (rec.onThen) {
              const eff = rec.onThen(rec.stats)
              if (Effect.isEffect(eff)) yield* Effect.ignore(eff)
            }
          }
          if (rec.onFinally) {
            const eff = rec.onFinally(rec.stats)
            if (Effect.isEffect(eff)) yield* Effect.ignore(eff)
          }
        }
      })

    const runSingleJobAttempt = (
      jobDef: JobDefinition<any, any, any>,
      decodedPayload: unknown
    ): Effect.Effect<void, unknown> => {
      let eff = jobDef.handle(decodedPayload)
      if (options.handlerContext) {
        eff = Effect.provide(eff, options.handlerContext)
      }
      if (jobDef.timeout !== undefined) {
        eff = Effect.timeout(eff, jobDef.timeout)
      }
      return eff as Effect.Effect<void, unknown>
    }

    const handleTerminalEnvelopeSuccess = (
      envelope: StoredJobEnvelope
    ): Effect.Effect<void, QueueError> =>
      Effect.gen(function* () {
        if (envelope.uniqueLockKey && envelope.releaseUniqueOnFinish) {
          yield* releaseUniqueLock(envelope.uniqueLockKey, envelope.id)
        }
        if (envelope.batchId) {
          yield* settleBatchJobOutcome(envelope.batchId, true)
        }
        if (envelope.chainRemaining && envelope.chainRemaining.length > 0) {
          const [nextHead, ...rest] = envelope.chainRemaining
          const nextDef = registry.get(nextHead!.jobName)
          if (!nextDef) {
            return yield* new QueueError({
              code: "unknown_job",
              jobName: nextHead!.jobName,
              message: `Unknown chained job "${nextHead!.jobName}".`
            })
          }
          const nowMs = yield* Clock.currentTimeMillis
          const nextEnvelope: StoredJobEnvelope = {
            id: `job_${randomUUID()}`,
            jobName: nextDef.name,
            queue: nextHead!.queue,
            payloadJson: nextHead!.payloadJson,
            attempts: 0,
            maxTries: nextDef.tries,
            availableAtMs: nowMs,
            createdAtMs: nowMs,
            ...(envelope.chainId !== undefined ? { chainId: envelope.chainId } : {}),
            ...(rest.length > 0 ? { chainRemaining: rest } : {})
          }
          yield* persistEnvelopeToDriver(nextEnvelope)
        } else if (envelope.chainId) {
          chainCatchCallbacks.delete(envelope.chainId)
        }
      })

    const handleTerminalEnvelopeFailure = (
      envelope: StoredJobEnvelope,
      failureCause: unknown
    ): Effect.Effect<void, QueueError> =>
      Effect.gen(function* () {
        if (envelope.uniqueLockKey) {
          yield* releaseUniqueLock(envelope.uniqueLockKey, envelope.id)
        }
        if (options.config.driver === "database" && db) {
          const q = db.quoteIdent
          const nowMs = yield* Clock.currentTimeMillis
          yield* Effect.ignore(
            db.exec(
              `INSERT INTO ${q("coalesce_failed_jobs")} (${q("id")}, ${q("queue")}, ${q("job_name")}, ${q("envelope_json")}, ${q("error_message")}, ${q("failed_at_ms")}) VALUES (?, ?, ?, ?, ?, ?)`,
              [
                envelope.id,
                envelope.queue,
                envelope.jobName,
                JSON.stringify(envelope),
                failureCause instanceof Error ? failureCause.message : String(failureCause),
                nowMs
              ],
              { role: "write" }
            )
          )
        }
        if (envelope.batchId) {
          yield* settleBatchJobOutcome(envelope.batchId, false, failureCause)
        }
        if (envelope.chainId) {
          const catchCb = chainCatchCallbacks.get(envelope.chainId)
          chainCatchCallbacks.delete(envelope.chainId)
          if (catchCb) {
            const eff = catchCb(failureCause)
            if (Effect.isEffect(eff)) yield* Effect.ignore(eff)
          }
        }
      })

    const executeEnvelopeWithRetries = (
      envelope: StoredJobEnvelope
    ): Effect.Effect<void, QueueError> =>
      Effect.gen(function* () {
        const jobDef = registry.get(envelope.jobName)
        if (!jobDef) {
          return yield* new QueueError({
            code: "unknown_job",
            jobName: envelope.jobName,
            message: `Unregistered job "${envelope.jobName}".`
          })
        }

        if (envelope.batchId) {
          const bRec = batchRecords.get(envelope.batchId)
          if (bRec?.stats.cancelled) {
            yield* settleBatchJobOutcome(envelope.batchId, true)
            return
          }
        }

        const decoded = yield* Schema.decodeUnknownEffect(jobDef.schema)(
          JSON.parse(envelope.payloadJson)
        ).pipe(
          Effect.mapError(
            (cause) =>
              new QueueError({
                code: "validation_failed",
                jobName: jobDef.name,
                message: `Job payload validation failed on decode for "${jobDef.name}": ${String(cause)}`,
                cause
              })
          )
        )

        // Sync mode loops retries in-fiber; async drivers re-enqueue with backoff!
        if (options.config.driver === "sync") {
          let attempt = envelope.attempts
          while (true) {
            attempt += 1
            const exit = yield* Effect.exit(runSingleJobAttempt(jobDef, decoded))
            if (Exit.isSuccess(exit)) {
              yield* handleTerminalEnvelopeSuccess({ ...envelope, attempts: attempt })
              return
            }
            const errCause = Exit.findErrorOption(exit)
            const unpacked = errCause._tag === "Some" ? errCause.value : exit.cause
            if (attempt >= envelope.maxTries) {
              yield* handleTerminalEnvelopeFailure({ ...envelope, attempts: attempt }, unpacked)
              return yield* new QueueError({
                code: "execution_failed",
                jobName: jobDef.name,
                message: `Sync job "${jobDef.name}" exhausted ${envelope.maxTries} tries: ${String(unpacked)}`,
                cause: unpacked
              })
            }
            const delayMs = computeBackoffDelayMs(jobDef.backoff, attempt)
            if (delayMs > 0) {
              yield* Clock.clockWith((clock) => clock.sleep(Duration.millis(delayMs)))
            }
          }
        }

        const nextAttempt = envelope.attempts + 1
        const exit = yield* Effect.exit(runSingleJobAttempt(jobDef, decoded))
        if (Exit.isSuccess(exit)) {
          yield* handleTerminalEnvelopeSuccess({ ...envelope, attempts: nextAttempt })
          return
        }

        const errCause = Exit.findErrorOption(exit)
        const unpacked = errCause._tag === "Some" ? errCause.value : exit.cause
        if (nextAttempt < envelope.maxTries) {
          const delayMs = computeBackoffDelayMs(jobDef.backoff, nextAttempt)
          const nowMs = yield* Clock.currentTimeMillis
          yield* persistEnvelopeToDriver({
            ...envelope,
            attempts: nextAttempt,
            availableAtMs: nowMs + delayMs
          })
          return
        }

        yield* handleTerminalEnvelopeFailure({ ...envelope, attempts: nextAttempt }, unpacked)
      })

    const validateAndEncodePayload = <Payload>(
      job: JobDefinition<Payload, any, any>,
      payload: Payload
    ): Effect.Effect<string, QueueError> =>
      Effect.gen(function* () {
        registry.set(job.name, job)
        const validated = yield* Schema.decodeUnknownEffect(job.schema)(payload).pipe(
          Effect.mapError(
            (cause) =>
              new QueueError({
                code: "validation_failed",
                jobName: job.name,
                message: `Invalid payload for job "${job.name}": ${String(cause)}`,
                cause
              })
          )
        )
        return JSON.stringify(validated)
      })

    const publishRespectingAfterCommit = (
      envelope: StoredJobEnvelope,
      afterCommit: boolean
    ): Effect.Effect<void, QueueError> => {
      if (!afterCommit || !db) {
        return persistEnvelopeToDriver(envelope)
      }
      return db.observeTransaction((outcome) => {
        if (outcome === "committed") {
          return Effect.ignore(persistEnvelopeToDriver(envelope))
        }
        if (envelope.uniqueLockKey) {
          return releaseUniqueLock(envelope.uniqueLockKey, envelope.id)
        }
      })
    }

    const claimNextDatabaseEnvelope = (
      queueName: string,
      nowMs: number
    ): Effect.Effect<StoredJobEnvelope | null, QueueError> =>
      Effect.gen(function* () {
        if (!db) return null
        const q = db.quoteIdent
        const tbl = q("coalesce_jobs")
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const lockClause =
                db.dialect === "sqlite" ? "" : " FOR UPDATE SKIP LOCKED"
              const rows = yield* db.query<{
                readonly id: string
                readonly envelope_json: string
              }>(
                `SELECT ${q("id")}, ${q("envelope_json")} FROM ${tbl} WHERE ${q("queue")} = ? AND ${q("available_at_ms")} <= ? AND ${q("reserved_at_ms")} IS NULL ORDER BY ${q("available_at_ms")} ASC, ${q("created_at_ms")} ASC LIMIT 1${lockClause}`,
                [queueName, nowMs],
                { role: "write" }
              )
              const picked = rows[0]
              if (!picked) return null
              const delRes = yield* db.exec(
                `DELETE FROM ${tbl} WHERE ${q("id")} = ? AND ${q("reserved_at_ms")} IS NULL`,
                [picked.id],
                { role: "write" }
              )
              if (delRes.rowCount === 0) return null
              return JSON.parse(picked.envelope_json) as StoredJobEnvelope
            })
          )
          .pipe(Effect.mapError(mapDriverErr))
      })

    const claimNextRedisEnvelope = (
      queueName: string,
      nowMs: number
    ): Effect.Effect<StoredJobEnvelope | null, QueueError> =>
      Effect.gen(function* () {
        if (options.config.driver !== "redis") return null
        const redis = options.config.redis
        const prefix = options.config.keyPrefix ?? "coalesce"
        const delayedKey = `${prefix}:queue:${queueName}:delayed`
        const readyKey = `${prefix}:queue:${queueName}:ready`

        const dueDelayed = yield* redis
          .zrangebyscore(delayedKey, "-inf", nowMs, { offset: 0, count: 25 })
          .pipe(Effect.mapError(mapDriverErr))
        for (const member of dueDelayed) {
          const removed = yield* redis.zrem(delayedKey, member).pipe(Effect.mapError(mapDriverErr))
          if (removed > 0) {
            yield* redis.rpush(readyKey, member).pipe(Effect.mapError(mapDriverErr))
          }
        }

        const raw = yield* redis.lpop(readyKey).pipe(Effect.mapError(mapDriverErr))
        if (raw === null) return null
        return JSON.parse(raw) as StoredJobEnvelope
      })

    const api: QueueApi = {
      driver: options.config.driver,
      registerJob(job) {
        registry.set(job.name, job)
      },

      dispatch: Effect.fn("Queue.dispatch")(function* (job, payload, dispatchOpts) {
        const payloadJson = yield* validateAndEncodePayload(job, payload)
        const nowMs = yield* Clock.currentTimeMillis
        const delayMs = durationToMs(dispatchOpts?.delay, 0)
        const jobId = `job_${randomUUID()}`
        const envelope: StoredJobEnvelope = {
          id: jobId,
          jobName: job.name,
          queue: dispatchOpts?.queue ?? job.queue,
          payloadJson,
          attempts: 0,
          maxTries: job.tries,
          availableAtMs: nowMs + delayMs,
          createdAtMs: nowMs
        }
        const afterCommit = dispatchOpts?.afterCommit ?? job.afterCommit
        yield* publishRespectingAfterCommit(envelope, afterCommit)
        return jobId
      }),

      dispatchUnique: Effect.fn("Queue.dispatchUnique")(function* (job, payload, dispatchOpts) {
        const payloadJson = yield* validateAndEncodePayload(job, payload)
        const nowMs = yield* Clock.currentTimeMillis
        const derivedKey =
          dispatchOpts?.uniqueKey ??
          (job.uniqueKey ? job.uniqueKey(payload) : `${job.name}:${payloadJson}`)
        const fullKey = `${job.name}:${derivedKey}`
        const explicitUniqueFor = dispatchOpts?.uniqueFor ?? job.uniqueFor
        const ttlMs = explicitUniqueFor !== undefined ? durationToMs(explicitUniqueFor, 300_000) : 300_000
        const jobId = `job_${randomUUID()}`

        const acquired = yield* acquireUniqueLock(fullKey, jobId, ttlMs, nowMs)
        if (!acquired) {
          return Option.none<JobId>()
        }

        const delayMs = durationToMs(dispatchOpts?.delay, 0)
        const envelope: StoredJobEnvelope = {
          id: jobId,
          jobName: job.name,
          queue: dispatchOpts?.queue ?? job.queue,
          payloadJson,
          attempts: 0,
          maxTries: job.tries,
          availableAtMs: nowMs + delayMs,
          createdAtMs: nowMs,
          uniqueLockKey: fullKey,
          releaseUniqueOnFinish: explicitUniqueFor === undefined
        }
        const afterCommit = dispatchOpts?.afterCommit ?? job.afterCommit
        yield* publishRespectingAfterCommit(envelope, afterCommit)
        return Option.some(jobId)
      }),

      chain: Effect.fn("Queue.chain")(function* (steps, hooks) {
        if (steps.length === 0) return null
        const encodedSteps: Array<SerializedChainStep> = []
        for (const step of steps) {
          const pJson = yield* validateAndEncodePayload(step.job, step.payload)
          encodedSteps.push({
            jobName: step.job.name,
            queue: step.queue ?? hooks?.queue ?? step.job.queue,
            payloadJson: pJson
          })
        }
        const [firstStep, ...rest] = encodedSteps
        const firstInv = steps[0]!
        const nowMs = yield* Clock.currentTimeMillis
        const delayMs = durationToMs(firstInv.delay, 0)
        const chainId = `chain_${randomUUID()}`
        if (hooks?.catch) {
          chainCatchCallbacks.set(chainId, hooks.catch)
        }
        const firstId = `job_${randomUUID()}`
        const envelope: StoredJobEnvelope = {
          id: firstId,
          jobName: firstStep!.jobName,
          queue: firstStep!.queue,
          payloadJson: firstStep!.payloadJson,
          attempts: 0,
          maxTries: firstInv.job.tries,
          availableAtMs: nowMs + delayMs,
          createdAtMs: nowMs,
          chainId,
          ...(rest.length > 0 ? { chainRemaining: rest } : {})
        }
        if (options.config.driver === "sync") {
          const syncExit = yield* Effect.exit(persistEnvelopeToDriver(envelope))
          // In sync mode, chain `catch` already ran; swallow inner failure if catch hook handled it
          if (Exit.isFailure(syncExit) && !hooks?.catch) {
            return yield* Effect.failCause(syncExit.cause)
          }
          return firstId
        }
        yield* persistEnvelopeToDriver(envelope)
        return firstId
      }),

      batch: Effect.fn("Queue.batch")(function* (batchOpts) {
        const batchId = `batch_${randomUUID()}`
        const batchName = batchOpts.name ?? batchId
        const nowMs = yield* Clock.currentTimeMillis
        const initialStats: BatchStats = {
          id: batchId,
          name: batchName,
          totalJobs: batchOpts.jobs.length,
          pendingJobs: batchOpts.jobs.length,
          failedJobs: 0,
          cancelled: false
        }

        if (options.config.driver === "database" && db) {
          const q = db.quoteIdent
          yield* db
            .exec(
              `INSERT INTO ${q("coalesce_job_batches")} (${q("id")}, ${q("name")}, ${q("total_jobs")}, ${q("pending_jobs")}, ${q("failed_jobs")}, ${q("cancelled")}, ${q("created_at_ms")}) VALUES (?, ?, ?, ?, 0, 0, ?)`,
              [batchId, batchName, batchOpts.jobs.length, batchOpts.jobs.length, nowMs],
              { role: "write" }
            )
            .pipe(Effect.mapError(mapDriverErr))
        }

        const record: BatchCallbackRecord = {
          stats: initialStats,
          allowFailures: batchOpts.allowFailures ?? false,
          onThen: batchOpts.then,
          onCatch: batchOpts.catch,
          onFinally: batchOpts.finally,
          catchFired: false,
          finallyFired: false
        }
        batchRecords.set(batchId, record)

        if (batchOpts.jobs.length === 0) {
          if (batchOpts.then) {
            const eff = batchOpts.then(initialStats)
            if (Effect.isEffect(eff)) yield* Effect.ignore(eff)
          }
          if (batchOpts.finally) {
            const eff = batchOpts.finally(initialStats)
            if (Effect.isEffect(eff)) yield* Effect.ignore(eff)
          }
          return initialStats
        }

        for (const item of batchOpts.jobs) {
          const pJson = yield* validateAndEncodePayload(item.job, item.payload)
          const delayMs = durationToMs(item.delay, 0)
          const env: StoredJobEnvelope = {
            id: `job_${randomUUID()}`,
            jobName: item.job.name,
            queue: item.queue ?? batchOpts.queue ?? item.job.queue,
            payloadJson: pJson,
            attempts: 0,
            maxTries: item.job.tries,
            availableAtMs: nowMs + delayMs,
            createdAtMs: nowMs,
            batchId
          }
          if (options.config.driver === "sync") {
            yield* Effect.ignore(persistEnvelopeToDriver(env))
          } else {
            yield* persistEnvelopeToDriver(env)
          }
        }

        return record.stats
      }),

      getBatch: Effect.fn("Queue.getBatch")(function* (batchId) {
        const mem = batchRecords.get(batchId)
        if (mem) return mem.stats
        if (options.config.driver === "database" && db) {
          const q = db.quoteIdent
          const rows = yield* db
            .query<{
              readonly id: string
              readonly name: string
              readonly total_jobs: number
              readonly pending_jobs: number
              readonly failed_jobs: number
              readonly cancelled: number
            }>(
              `SELECT ${q("id")}, ${q("name")}, ${q("total_jobs")}, ${q("pending_jobs")}, ${q("failed_jobs")}, ${q("cancelled")} FROM ${q("coalesce_job_batches")} WHERE ${q("id")} = ?`,
              [batchId]
            )
            .pipe(Effect.mapError(mapDriverErr))
          const r = rows[0]
          if (!r) return null
          return {
            id: r.id,
            name: r.name,
            totalJobs: Number(r.total_jobs),
            pendingJobs: Number(r.pending_jobs),
            failedJobs: Number(r.failed_jobs),
            cancelled: Number(r.cancelled) !== 0
          }
        }
        return null
      }),

      workOnce: Effect.fn("Queue.workOnce")(function* (workOpts) {
        const queueName = workOpts?.queue ?? "default"
        const nowMs = yield* Clock.currentTimeMillis

        if (options.config.driver === "sync") {
          return { processed: false }
        }

        if (options.config.driver === "database") {
          const claimed = yield* claimNextDatabaseEnvelope(queueName, nowMs)
          if (!claimed) return { processed: false }
          yield* executeEnvelopeWithRetries(claimed)
          return { processed: true, jobId: claimed.id }
        }

        if (options.config.driver === "redis") {
          const claimed = yield* claimNextRedisEnvelope(queueName, nowMs)
          if (!claimed) return { processed: false }
          yield* executeEnvelopeWithRetries(claimed)
          return { processed: true, jobId: claimed.id }
        }

        if (options.config.driver === "sqs" && sqsState) {
          const qUrl = yield* resolveSqsQueueUrl(queueName)
          const msgs = yield* sqsState.client
            .receiveMessages(qUrl, { maxMessages: 1, waitTimeSeconds: 0 })
            .pipe(Effect.mapError(mapDriverErr))
          const msg = msgs[0]
          if (!msg) return { processed: false }
          const envelope = JSON.parse(msg.body) as StoredJobEnvelope
          // Delete current SQS message and let executeEnvelopeWithRetries re-enqueue with DelaySeconds on retry
          yield* sqsState.client
            .deleteMessage(qUrl, msg.receiptHandle)
            .pipe(Effect.mapError(mapDriverErr))
          yield* executeEnvelopeWithRetries(envelope)
          return { processed: true, jobId: envelope.id }
        }

        return { processed: false }
      }),

      workUntilEmpty: Effect.fn("Queue.workUntilEmpty")(function* (workOpts) {
        const maxJobs = workOpts?.maxJobs ?? 1_000
        let count = 0
        while (count < maxJobs) {
          const step = yield* api.workOnce({ queue: workOpts?.queue })
          if (!step.processed) break
          count += 1
        }
        return count
      }),

      startWorker: (workerOpts) =>
        Effect.gen(function* () {
          const pollMs = Math.max(5, workerOpts?.pollIntervalMs ?? 25)
          const defaultShutdownMs = workerOpts?.shutdownTimeoutMs ?? 20_000
          let draining = false
          let processed = 0
          const stoppedDeferred = yield* Deferred.make<void>()

          const loop = Effect.gen(function* () {
            while (!draining) {
              const stepExit = yield* Effect.exit(api.workOnce({ queue: workerOpts?.queue }))
              if (Exit.isSuccess(stepExit) && stepExit.value.processed) {
                processed += 1
                continue
              }
              if (draining) break
              yield* Clock.clockWith((clock) => clock.sleep(Duration.millis(pollMs)))
            }
          }).pipe(
            Effect.ensuring(Deferred.succeed(stoppedDeferred, undefined))
          )

          yield* Effect.forkDetach(loop)

          const handle: QueueWorkerHandle = {
            shutdown: (timeoutMs = defaultShutdownMs) => {
              draining = true
              return Effect.gen(function* () {
                const awaited = yield* Effect.timeoutOption(
                  Deferred.await(stoppedDeferred),
                  Duration.millis(timeoutMs)
                )
                if (Option.isNone(awaited)) {
                  return yield* new QueueError({
                    code: "shutdown_timeout",
                    message: `Queue worker drain exceeded shutdownTimeoutMs (${timeoutMs}ms).`
                  })
                }
              })
            },
            processedCount: () => processed,
            isDraining: () => draining
          }
          return handle
        })
    }

    return api
  })
}

export function makeQueueLayer(
  options: MakeQueueLayerOptions
): Layer.Layer<Queue, QueueError | DbError> {
  return Layer.effect(Queue, Effect.map(makeQueueService(options), (api) => Queue.of(api)))
}
