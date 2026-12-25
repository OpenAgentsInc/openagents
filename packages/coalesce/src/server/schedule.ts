/**
 * Version-Controlled Cron `Schedule` Registry (`#15086`).
 *
 * Supports standard 5-field UTC cron expressions, fluent cadence helpers,
 * `withoutOverlapping` lease mutexes, and `isolated: true` (`--isolated`)
 * distributed single-replica per-minute slot claims across `memory`, `database`, and `redis`.
 */
import { randomUUID } from "node:crypto"
import { Clock, Duration, Effect, Exit, Option, Schema } from "effect"
import type { Db, DbError } from "./db.js"
import type { RedisWireClient, RedisWireError } from "./drivers/redisWire.js"
import { type JobDefinition, Queue, type QueueError } from "./queue.js"

export class ScheduleError extends Schema.TaggedError<ScheduleError>()(
  "ScheduleError",
  {
    code: Schema.Literals(["invalid_cron", "lock_store_error", "task_failed"]),
    taskName: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface ParsedCron5Field {
  readonly expression: string
  readonly minutes: ReadonlySet<number>
  readonly hours: ReadonlySet<number>
  readonly daysOfMonth: ReadonlySet<number>
  readonly months: ReadonlySet<number>
  readonly daysOfWeek: ReadonlySet<number>
  readonly domWildcard: boolean
  readonly dowWildcard: boolean
}

function parseCronField(
  rawField: string,
  min: number,
  max: number,
  normalizeSevenToZero = false
): { readonly values: ReadonlySet<number>; readonly isWildcard: boolean } {
  const trimmed = rawField.trim()
  if (trimmed === "*") {
    const all = new Set<number>()
    for (let v = min; v <= max; v++) {
      all.add(normalizeSevenToZero && v === 7 ? 0 : v)
    }
    return { values: all, isWildcard: true }
  }

  const out = new Set<number>()
  for (const part of trimmed.split(",")) {
    const slashIdx = part.indexOf("/")
    const rangeExpr = slashIdx === -1 ? part : part.slice(0, slashIdx)
    const step = slashIdx === -1 ? 1 : Number(part.slice(slashIdx + 1))
    if (!Number.isInteger(step) || step <= 0) {
      throw new ScheduleError({
        code: "invalid_cron",
        message: `Invalid cron step in field "${rawField}"`
      })
    }

    let start = min
    let end = max
    if (rangeExpr !== "*") {
      const dashIdx = rangeExpr.indexOf("-")
      if (dashIdx === -1) {
        const single = Number(rangeExpr)
        if (!Number.isInteger(single) || single < min || single > max) {
          throw new ScheduleError({
            code: "invalid_cron",
            message: `Cron value "${rangeExpr}" out of bounds [${min}..${max}]`
          })
        }
        start = single
        end = slashIdx === -1 ? single : max
      } else {
        start = Number(rangeExpr.slice(0, dashIdx))
        end = Number(rangeExpr.slice(dashIdx + 1))
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < min ||
          end > max ||
          start > end
        ) {
          throw new ScheduleError({
            code: "invalid_cron",
            message: `Invalid cron range "${rangeExpr}" for bounds [${min}..${max}]`
          })
        }
      }
    }

    for (let v = start; v <= end; v += step) {
      out.add(normalizeSevenToZero && v === 7 ? 0 : v)
    }
  }

  if (out.size === 0) {
    throw new ScheduleError({
      code: "invalid_cron",
      message: `Empty cron field "${rawField}"`
    })
  }
  return { values: out, isWildcard: false }
}

export function parseCronExpression(expression: string): ParsedCron5Field {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) {
    throw new ScheduleError({
      code: "invalid_cron",
      message: `Expected 5-field cron expression, received "${expression}"`
    })
  }
  const minF = parseCronField(fields[0]!, 0, 59)
  const hourF = parseCronField(fields[1]!, 0, 23)
  const domF = parseCronField(fields[2]!, 1, 31)
  const monF = parseCronField(fields[3]!, 1, 12)
  const dowF = parseCronField(fields[4]!, 0, 7, true)

  return {
    expression: expression.trim(),
    minutes: minF.values,
    hours: hourF.values,
    daysOfMonth: domF.values,
    months: monF.values,
    daysOfWeek: dowF.values,
    domWildcard: domF.isWildcard,
    dowWildcard: dowF.isWildcard
  }
}

/**
 * Evaluates a parsed 5-field cron expression against a UTC epoch timestamp (`ms`).
 * Follows POSIX Vixie cron semantics when both Day-of-Month and Day-of-Week are restricted.
 */
export function isCronDueUtc(parsed: ParsedCron5Field, epochMs: number): boolean {
  const d = new Date(epochMs)
  const minute = d.getUTCMinutes()
  const hour = d.getUTCHours()
  const dom = d.getUTCDate()
  const month = d.getUTCMonth() + 1
  const dow = d.getUTCDay()

  if (!parsed.minutes.has(minute)) return false
  if (!parsed.hours.has(hour)) return false
  if (!parsed.months.has(month)) return false

  const domMatch = parsed.daysOfMonth.has(dom)
  const dowMatch = parsed.daysOfWeek.has(dow)

  if (!parsed.domWildcard && !parsed.dowWildcard) {
    return domMatch || dowMatch
  }
  return domMatch && dowMatch
}

export interface ScheduleLockStore {
  readonly tryAcquire: (
    key: string,
    ownerToken: string,
    ttlMs: number,
    nowMs: number
  ) => Effect.Effect<boolean, ScheduleError>
  readonly releaseIfOwner: (key: string, ownerToken: string) => Effect.Effect<void>
}

export function createMemoryScheduleLockStore(): ScheduleLockStore {
  const leases = new Map<string, { readonly owner: string; readonly expiresAtMs: number }>()
  return {
    tryAcquire: (key, ownerToken, ttlMs, nowMs) =>
      Effect.sync(() => {
        const cur = leases.get(key)
        if (cur && cur.expiresAtMs > nowMs) {
          return false
        }
        leases.set(key, { owner: ownerToken, expiresAtMs: nowMs + Math.max(1, ttlMs) })
        return true
      }),
    releaseIfOwner: (key, ownerToken) =>
      Effect.sync(() => {
        const cur = leases.get(key)
        if (cur && cur.owner === ownerToken) {
          leases.delete(key)
        }
      })
  }
}

export function createRedisScheduleLockStore(
  redis: RedisWireClient,
  keyPrefix = "coalesce"
): ScheduleLockStore {
  return {
    tryAcquire: (key, ownerToken, ttlMs) =>
      redis.setNxPx(`${keyPrefix}:${key}`, ownerToken, ttlMs).pipe(
        Effect.mapError(
          (cause: RedisWireError) =>
            new ScheduleError({
              code: "lock_store_error",
              message: `Redis schedule lock failed: ${cause.message}`,
              cause
            })
        )
      ),
    releaseIfOwner: (key, ownerToken) =>
      Effect.asVoid(Effect.ignore(redis.releaseLockIfOwner(`${keyPrefix}:${key}`, ownerToken)))
  }
}

export function createDatabaseScheduleLockStore(
  db: Db["Service"]
): Effect.Effect<ScheduleLockStore, DbError> {
  const q = db.quoteIdent
  const tbl = q("coalesce_schedule_locks")
  const suffix = db.dialect === "mysql" ? " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4" : ""
  return Effect.gen(function* () {
    yield* db.exec(
      `CREATE TABLE IF NOT EXISTS ${tbl} (
        ${q("lock_key")} VARCHAR(191) PRIMARY KEY,
        ${q("owner_token")} VARCHAR(191) NOT NULL,
        ${q("expires_at_ms")} BIGINT NOT NULL
      )${suffix}`,
      [],
      { role: "write" }
    )
    return {
      tryAcquire: (key, ownerToken, ttlMs, nowMs) =>
        Effect.gen(function* () {
          yield* db.exec(`DELETE FROM ${tbl} WHERE ${q("expires_at_ms")} <= ?`, [nowMs], {
            role: "write"
          })
          const sql =
            db.dialect === "mysql"
              ? `INSERT IGNORE INTO ${tbl} (${q("lock_key")}, ${q("owner_token")}, ${q("expires_at_ms")}) VALUES (?, ?, ?)`
              : `INSERT INTO ${tbl} (${q("lock_key")}, ${q("owner_token")}, ${q("expires_at_ms")}) VALUES (?, ?, ?) ON CONFLICT (${q("lock_key")}) DO NOTHING`
          const res = yield* db.exec(sql, [key, ownerToken, nowMs + Math.max(1, ttlMs)], {
            role: "write"
          })
          return res.rowCount > 0
        }).pipe(
          Effect.mapError(
            (cause) =>
              new ScheduleError({
                code: "lock_store_error",
                message: `Database schedule lock failed: ${cause.message}`,
                cause
              })
          )
        ),
      releaseIfOwner: (key, ownerToken) =>
        Effect.asVoid(
          Effect.ignore(
            db.exec(
              `DELETE FROM ${tbl} WHERE ${q("lock_key")} = ? AND ${q("owner_token")} = ?`,
              [key, ownerToken],
              { role: "write" }
            )
          )
        )
    }
  })
}

export interface ScheduledTaskBuilder {
  cron(expression: string): ScheduledTaskBuilder
  everyMinute(): ScheduledTaskBuilder
  everyFiveMinutes(): ScheduledTaskBuilder
  everyFifteenMinutes(): ScheduledTaskBuilder
  hourly(): ScheduledTaskBuilder
  dailyAt(hhMmUtc: string): ScheduledTaskBuilder
  withoutOverlapping(maxLockTtl?: Duration.Input | undefined): ScheduledTaskBuilder
  isolated(enabled?: boolean | undefined): ScheduledTaskBuilder
}

export interface ScheduledTaskEntry {
  readonly name: string
  readonly cron: ParsedCron5Field
  readonly withoutOverlappingTtlMs: number | null
  readonly isolated: boolean
  readonly execute: () => Effect.Effect<void, unknown>
}

export interface ScheduleRegistrar {
  job<Payload>(
    jobDef: JobDefinition<Payload, any, any>,
    payload: Payload,
    options?: { readonly name?: string | undefined; readonly queue?: string | undefined }
  ): ScheduledTaskBuilder
  effect<E = never>(
    name: string,
    run: () => Effect.Effect<void, E>
  ): ScheduledTaskBuilder
}

export interface ScheduleTickOutcome {
  readonly taskName: string
  readonly status: "executed" | "skipped_overlap" | "skipped_isolated" | "failed"
  readonly errorMessage?: string | undefined
}

export interface DefinedSchedule {
  readonly tasks: () => ReadonlyArray<ScheduledTaskEntry>
  readonly dueTaskNames: (atEpochMs?: number | undefined) => Effect.Effect<ReadonlyArray<string>>
  readonly runDue: (options?: {
    readonly isolated?: boolean | undefined
    readonly lockStore?: ScheduleLockStore | undefined
    readonly replicaId?: string | undefined
  }) => Effect.Effect<ReadonlyArray<ScheduleTickOutcome>, ScheduleError | QueueError>
}

interface MutableTaskDraft {
  readonly name: string
  cronExpr: string
  withoutOverlappingTtlMs: number | null
  isolatedFlag: boolean
  readonly execute: () => Effect.Effect<void, unknown>
}

export const Schedule = {
  define(configure: (cron: ScheduleRegistrar) => void): DefinedSchedule {
    const drafts: Array<MutableTaskDraft> = []

    const makeBuilder = (draft: MutableTaskDraft): ScheduledTaskBuilder => {
      const builder: ScheduledTaskBuilder = {
        cron(expression) {
          parseCronExpression(expression)
          draft.cronExpr = expression
          return builder
        },
        everyMinute() {
          draft.cronExpr = "* * * * *"
          return builder
        },
        everyFiveMinutes() {
          draft.cronExpr = "*/5 * * * *"
          return builder
        },
        everyFifteenMinutes() {
          draft.cronExpr = "*/15 * * * *"
          return builder
        },
        hourly() {
          draft.cronExpr = "0 * * * *"
          return builder
        },
        dailyAt(hhMmUtc) {
          const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhMmUtc.trim())
          if (!m) {
            throw new ScheduleError({
              code: "invalid_cron",
              taskName: draft.name,
              message: `Invalid dailyAt UTC time "${hhMmUtc}" (expected HH:MM).`
            })
          }
          draft.cronExpr = `${Number(m[2])} ${Number(m[1])} * * *`
          return builder
        },
        withoutOverlapping(maxLockTtl = Duration.minutes(15)) {
          draft.withoutOverlappingTtlMs = Math.max(
            1,
            Math.trunc(Duration.toMillis(Duration.fromInputUnsafe(maxLockTtl)))
          )
          return builder
        },
        isolated(enabled = true) {
          draft.isolatedFlag = enabled
          return builder
        }
      }
      return builder
    }

    const registrar: ScheduleRegistrar = {
      job(jobDef, payload, opts) {
        const draft: MutableTaskDraft = {
          name: opts?.name ?? `job:${jobDef.name}`,
          cronExpr: "* * * * *",
          withoutOverlappingTtlMs: null,
          isolatedFlag: false,
          execute: () =>
            Effect.gen(function* () {
              const queueOpt = yield* Effect.serviceOption(Queue)
              if (Option.isNone(queueOpt)) {
                return yield* new ScheduleError({
                  code: "task_failed",
                  taskName: opts?.name ?? `job:${jobDef.name}`,
                  message: "Queue service is required to run scheduled job tasks."
                })
              }
              yield* queueOpt.value.dispatch(jobDef, payload, { queue: opts?.queue })
            })
        }
        drafts.push(draft)
        return makeBuilder(draft)
      },
      effect(name, run) {
        const draft: MutableTaskDraft = {
          name,
          cronExpr: "* * * * *",
          withoutOverlappingTtlMs: null,
          isolatedFlag: false,
          execute: run
        }
        drafts.push(draft)
        return makeBuilder(draft)
      }
    }

    configure(registrar)

    const compiledTasks: ReadonlyArray<ScheduledTaskEntry> = drafts.map((d) => ({
      name: d.name,
      cron: parseCronExpression(d.cronExpr),
      withoutOverlappingTtlMs: d.withoutOverlappingTtlMs,
      isolated: d.isolatedFlag,
      execute: d.execute
    }))

    const defaultMemoryLockStore = createMemoryScheduleLockStore()

    return {
      tasks: () => compiledTasks,
      dueTaskNames: (atEpochMs) =>
        Effect.gen(function* () {
          const ts = atEpochMs ?? (yield* Clock.currentTimeMillis)
          return compiledTasks.filter((t) => isCronDueUtc(t.cron, ts)).map((t) => t.name)
        }),
      runDue: (runOpts) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const epochMinute = Math.floor(nowMs / 60_000)
          const lockStore = runOpts?.lockStore ?? defaultMemoryLockStore
          const replicaId = runOpts?.replicaId ?? `rep_${randomUUID().slice(0, 8)}`
          const outcomes: Array<ScheduleTickOutcome> = []

          for (const task of compiledTasks) {
            if (!isCronDueUtc(task.cron, nowMs)) continue

            // 1. Cluster single-replica slot lock (`isolated: true` or CLI `--isolated`)
            if (task.isolated || runOpts?.isolated === true) {
              const slotKey = `schedule:slot:${task.name}:${epochMinute}`
              const wonSlot = yield* lockStore.tryAcquire(
                slotKey,
                replicaId,
                120_000,
                nowMs
              )
              if (!wonSlot) {
                outcomes.push({ taskName: task.name, status: "skipped_isolated" })
                continue
              }
            }

            // 2. Overlap mutex (`withoutOverlapping`)
            let overlapToken: string | null = null
            if (task.withoutOverlappingTtlMs !== null) {
              overlapToken = `${replicaId}:${randomUUID()}`
              const acquiredOverlap = yield* lockStore.tryAcquire(
                `schedule:overlap:${task.name}`,
                overlapToken,
                task.withoutOverlappingTtlMs,
                nowMs
              )
              if (!acquiredOverlap) {
                outcomes.push({ taskName: task.name, status: "skipped_overlap" })
                continue
              }
            }

            const execExit = yield* Effect.exit(
              overlapToken !== null
                ? Effect.ensuring(
                    task.execute(),
                    lockStore.releaseIfOwner(`schedule:overlap:${task.name}`, overlapToken)
                  )
                : task.execute()
            )

            if (Exit.isSuccess(execExit)) {
              outcomes.push({ taskName: task.name, status: "executed" })
            } else {
              const errOpt = Exit.findErrorOption(execExit)
              const errVal = errOpt._tag === "Some" ? errOpt.value : execExit.cause
              outcomes.push({
                taskName: task.name,
                status: "failed",
                errorMessage: errVal instanceof Error ? errVal.message : String(errVal)
              })
            }
          }

          return outcomes
        })
    }
  },
  parseCronExpression,
  isCronDueUtc,
  createMemoryScheduleLockStore,
  createRedisScheduleLockStore,
  createDatabaseScheduleLockStore
} as const
