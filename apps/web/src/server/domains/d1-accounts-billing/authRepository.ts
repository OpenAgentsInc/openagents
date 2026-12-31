/**
 * Domain D1 Auth Session Revocation & Distributed Rate-Limit SQL Repository.
 */
import { type DbApi, DbError, normalizeRateLimitIp } from "@openagentsinc/server-core/server"
import { Clock, Effect } from "effect"
import {
  authRateLimitsTable,
  revokedSessionsTable
} from "../../db/catalogDomainsPart1.ts"
import { buildUpsertRowSql, encodeRowForSql } from "../../db/sqlCodec.ts"
import { decodeCatalogRow } from "./dbRuntime.ts"

export interface RevokedSessionDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly sid: string
  readonly accountId: string
  readonly revokedAtMs: number
  readonly reason?: string | undefined
  readonly expiresAtMs?: number | undefined
}

export interface AuthRateLimitBucketDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly bucketKey: string
  readonly count: number
  readonly windowStartMs: number
  readonly windowMs: number
  readonly updatedAtMs: number
}

export interface SqlRateLimitPolicy {
  readonly name: string
  readonly limit: number
  readonly windowSeconds: number
}

export interface SqlRateLimitDecision {
  readonly allowed: boolean
  readonly policy: SqlRateLimitPolicy
  readonly remaining: number
  readonly resetSeconds: number
  readonly resetAtMs: number
}

export interface D1AuthRepository {
  readonly isSessionRevoked: (
    sid: string,
    nowMs?: number | undefined
  ) => Effect.Effect<boolean, DbError>
  readonly getRevokedSession: (
    sid: string
  ) => Effect.Effect<RevokedSessionDoc | null, DbError>
  readonly revokeSession: (input: {
    readonly sid: string
    readonly accountId: string
    readonly revokedAtMs?: number | undefined
    readonly reason?: string | undefined
    readonly expiresAtMs?: number | undefined
  }) => Effect.Effect<{ readonly ok: true; readonly alreadyRevoked: boolean }, DbError>
  readonly consumeBucket: (
    bucketKey: string,
    policy: SqlRateLimitPolicy,
    nowMs?: number | undefined
  ) => Effect.Effect<SqlRateLimitDecision, DbError>
  readonly consumeClientIpBucket: (
    rawIp: string | null | undefined,
    scope: string,
    policy: SqlRateLimitPolicy,
    nowMs?: number | undefined
  ) => Effect.Effect<SqlRateLimitDecision, DbError>
  readonly checkAndConsumeMagicStart: (
    emailHash: string,
    policy: SqlRateLimitPolicy,
    nowMs?: number | undefined
  ) => Effect.Effect<SqlRateLimitDecision, DbError>
  readonly checkMagicVerifyAllowed: (
    emailHash: string,
    shortPolicy: SqlRateLimitPolicy,
    hourlyPolicy: SqlRateLimitPolicy,
    nowMs?: number | undefined
  ) => Effect.Effect<SqlRateLimitDecision, DbError>
  readonly recordMagicVerifyFailure: (
    emailHash: string,
    shortPolicy: SqlRateLimitPolicy,
    hourlyPolicy: SqlRateLimitPolicy,
    nowMs?: number | undefined
  ) => Effect.Effect<void, DbError>
  readonly resetMagicVerify: (emailHash: string) => Effect.Effect<void, DbError>
}

const DEFAULT_REVOKED_SESSION_TTL_MS = 35 * 24 * 60 * 60 * 1000

const clampWindowMs = (windowSeconds: number): number =>
  Math.min(Math.max(1_000, Math.floor(windowSeconds * 1000)), 86_400_000)

export function normalizeClientRateLimitKey(rawIp: string | null | undefined): string {
  if (!rawIp) return "local"
  const trimmed = rawIp.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "local" || trimmed === "unknown") {
    return "local"
  }
  const normalized = normalizeRateLimitIp(trimmed)
  return normalized === "unknown" ? trimmed.toLowerCase().slice(0, 128) : normalized
}

export function makeD1AuthRepository(options: {
  readonly db: DbApi
  readonly now?: (() => number) | undefined
}): D1AuthRepository {
  const { db } = options
  const q = db.quoteIdent
  const revokedTableSql = q(revokedSessionsTable.sqlName)
  const rateLimitsTableSql = q(authRateLimitsTable.sqlName)

  const resolveNowMs = (explicit?: number | undefined): Effect.Effect<number> => {
    if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) {
      return Effect.succeed(Math.floor(explicit))
    }
    if (options.now !== undefined) {
      return Effect.sync(() => Math.floor(options.now!()))
    }
    return Clock.currentTimeMillis
  }

  const readBucket = (bucketKey: string): Effect.Effect<AuthRateLimitBucketDoc | null, DbError> =>
    db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${rateLimitsTableSql} WHERE ${q("bucket_key")} = ? LIMIT 1`,
        [bucketKey]
      )
      .pipe(
        Effect.map((rows) =>
          rows[0] ? decodeCatalogRow<AuthRateLimitBucketDoc>(authRateLimitsTable, rows[0]) : null
        )
      )

  const writeBucket = (
    existing: AuthRateLimitBucketDoc | null,
    doc: {
      readonly bucketKey: string
      readonly count: number
      readonly windowStartMs: number
      readonly windowMs: number
      readonly updatedAtMs: number
    }
  ): Effect.Effect<void, DbError> => {
    const encoded = encodeRowForSql(
      authRateLimitsTable,
      {
        _id: existing?._id ?? `arlm:${doc.bucketKey}`,
        _creationTime: existing?._creationTime ?? doc.updatedAtMs,
        ...doc
      },
      { dialect: db.dialect, nowMs: doc.updatedAtMs }
    )
    const stmt = buildUpsertRowSql(authRateLimitsTable, encoded, db.dialect)
    return Effect.asVoid(db.exec(stmt.sql, stmt.params, { role: "write" }))
  }

  const peekBucketState = (
    existing: AuthRateLimitBucketDoc | null,
    windowMs: number,
    nowMs: number
  ) => {
    if (!existing || existing.windowStartMs + existing.windowMs <= nowMs) {
      const resetAtMs = nowMs + windowMs
      return {
        count: 0,
        resetAtMs,
        resetSeconds: Math.max(1, Math.ceil(windowMs / 1000))
      }
    }
    const resetAtMs = existing.windowStartMs + existing.windowMs
    return {
      count: existing.count,
      resetAtMs,
      resetSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000))
    }
  }

  const consumeBucketImpl = (
    bucketKey: string,
    policy: SqlRateLimitPolicy,
    explicitNowMs?: number | undefined
  ): Effect.Effect<SqlRateLimitDecision, DbError> =>
    Effect.gen(function* () {
      const nowMs = yield* resolveNowMs(explicitNowMs)
      const limit = Math.max(0, Math.floor(policy.limit))
      const windowMs = clampWindowMs(policy.windowSeconds)

      return yield* db.transaction(
        Effect.gen(function* () {
          const existing = yield* readBucket(bucketKey)
          if (!existing || existing.windowStartMs + existing.windowMs <= nowMs) {
            const resetAtMs = nowMs + windowMs
            const allowed = limit > 0
            const nextCount = allowed ? 1 : 0
            yield* writeBucket(existing, {
              bucketKey,
              count: nextCount,
              windowStartMs: nowMs,
              windowMs,
              updatedAtMs: nowMs
            })
            return {
              allowed,
              policy,
              remaining: allowed ? Math.max(0, limit - 1) : 0,
              resetSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
              resetAtMs
            }
          }

          const resetAtMs = existing.windowStartMs + existing.windowMs
          const resetSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000))
          if (existing.count >= limit) {
            return {
              allowed: false,
              policy,
              remaining: 0,
              resetSeconds,
              resetAtMs
            }
          }

          const nextCount = existing.count + 1
          yield* writeBucket(existing, {
            bucketKey,
            count: nextCount,
            windowStartMs: existing.windowStartMs,
            windowMs: existing.windowMs,
            updatedAtMs: nowMs
          })
          return {
            allowed: true,
            policy,
            remaining: Math.max(0, limit - nextCount),
            resetSeconds,
            resetAtMs
          }
        }),
        { isolationLevel: "serializable", maxConflictRetries: 5 }
      )
    })

  return {
    getRevokedSession: (sid) => {
      const cleanSid = sid.trim()
      if (cleanSid.length === 0) return Effect.succeed(null)
      return db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${revokedTableSql} WHERE ${q("sid")} = ? LIMIT 1`,
          [cleanSid]
        )
        .pipe(
          Effect.map((rows) =>
            rows[0] ? decodeCatalogRow<RevokedSessionDoc>(revokedSessionsTable, rows[0]) : null
          )
        )
    },

    isSessionRevoked: (sid, explicitNowMs) =>
      Effect.gen(function* () {
        const cleanSid = sid.trim()
        if (cleanSid.length === 0) return false
        const nowMs = yield* resolveNowMs(explicitNowMs)
        const rows = yield* db.query<Record<string, unknown>>(
          `SELECT * FROM ${revokedTableSql} WHERE ${q("sid")} = ? LIMIT 1`,
          [cleanSid]
        )
        const row = rows[0]
        if (!row) return false
        const doc = decodeCatalogRow<RevokedSessionDoc>(revokedSessionsTable, row)
        if (doc.expiresAtMs !== undefined && doc.expiresAtMs <= nowMs) {
          return false
        }
        return true
      }),

    revokeSession: (input) =>
      Effect.gen(function* () {
        const cleanSid = input.sid.trim()
        const cleanAccountId = input.accountId.trim()
        if (cleanSid.length === 0 || cleanAccountId.length === 0) {
          return { ok: true as const, alreadyRevoked: false }
        }
        const nowMs = yield* resolveNowMs(input.revokedAtMs)
        return yield* db.transaction(
          Effect.gen(function* () {
            const rows = yield* db.query<Record<string, unknown>>(
              `SELECT * FROM ${revokedTableSql} WHERE ${q("sid")} = ? LIMIT 1`,
              [cleanSid]
            )
            if (rows[0]) {
              const existing = decodeCatalogRow<RevokedSessionDoc>(revokedSessionsTable, rows[0])
              if (existing.expiresAtMs === undefined || existing.expiresAtMs > nowMs) {
                return { ok: true as const, alreadyRevoked: true }
              }
            }
            const existingId = rows[0] ? String(rows[0]["id"]) : `revs:${cleanSid}`
            const encoded = encodeRowForSql(
              revokedSessionsTable,
              {
                _id: existingId,
                _creationTime: nowMs,
                sid: cleanSid,
                accountId: cleanAccountId,
                revokedAtMs: nowMs,
                ...(input.reason !== undefined ? { reason: input.reason } : {}),
                expiresAtMs: input.expiresAtMs ?? nowMs + DEFAULT_REVOKED_SESSION_TTL_MS
              },
              { dialect: db.dialect, nowMs }
            )
            const stmt = buildUpsertRowSql(revokedSessionsTable, encoded, db.dialect)
            yield* db.exec(stmt.sql, stmt.params, { role: "write" })
            return { ok: true as const, alreadyRevoked: false }
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    consumeBucket: consumeBucketImpl,

    consumeClientIpBucket: (rawIp, scope, policy, explicitNowMs) => {
      const ipKey = normalizeClientRateLimitKey(rawIp)
      return consumeBucketImpl(`ip:${scope}:${ipKey}`, policy, explicitNowMs)
    },

    checkAndConsumeMagicStart: (emailHash, policy, explicitNowMs) =>
      consumeBucketImpl(`magic-start:${emailHash.trim().toLowerCase()}`, policy, explicitNowMs),

    checkMagicVerifyAllowed: (emailHash, shortPolicy, hourlyPolicy, explicitNowMs) =>
      Effect.gen(function* () {
        const nowMs = yield* resolveNowMs(explicitNowMs)
        const cleanHash = emailHash.trim().toLowerCase()
        const shortWindowMs = clampWindowMs(shortPolicy.windowSeconds)
        const hourlyWindowMs = clampWindowMs(hourlyPolicy.windowSeconds)
        const shortLimit = Math.max(1, Math.floor(shortPolicy.limit))
        const hourlyLimit = Math.max(1, Math.floor(hourlyPolicy.limit))

        const [shortDoc, hourlyDoc] = yield* Effect.all([
          readBucket(`magic-verify-10m:${cleanHash}`),
          readBucket(`magic-verify-fail:${cleanHash}`)
        ])

        const shortState = peekBucketState(shortDoc, shortWindowMs, nowMs)
        const hourlyState = peekBucketState(hourlyDoc, hourlyWindowMs, nowMs)

        if (hourlyState.count >= hourlyLimit) {
          return {
            allowed: false,
            policy: hourlyPolicy,
            remaining: 0,
            resetSeconds: hourlyState.resetSeconds,
            resetAtMs: hourlyState.resetAtMs
          }
        }
        if (shortState.count >= shortLimit) {
          return {
            allowed: false,
            policy: shortPolicy,
            remaining: 0,
            resetSeconds: shortState.resetSeconds,
            resetAtMs: shortState.resetAtMs
          }
        }

        const remainingShort = Math.max(0, shortLimit - shortState.count)
        const remainingHourly = Math.max(0, hourlyLimit - hourlyState.count)
        if (remainingHourly < remainingShort) {
          return {
            allowed: true,
            policy: hourlyPolicy,
            remaining: remainingHourly,
            resetSeconds: hourlyState.resetSeconds,
            resetAtMs: hourlyState.resetAtMs
          }
        }
        return {
          allowed: true,
          policy: shortPolicy,
          remaining: remainingShort,
          resetSeconds: shortState.resetSeconds,
          resetAtMs: shortState.resetAtMs
        }
      }),

    recordMagicVerifyFailure: (emailHash, shortPolicy, hourlyPolicy, explicitNowMs) =>
      Effect.gen(function* () {
        const nowMs = yield* resolveNowMs(explicitNowMs)
        const cleanHash = emailHash.trim().toLowerCase()
        const shortKey = `magic-verify-10m:${cleanHash}`
        const hourlyKey = `magic-verify-fail:${cleanHash}`
        const shortWindowMs = clampWindowMs(shortPolicy.windowSeconds)
        const hourlyWindowMs = clampWindowMs(hourlyPolicy.windowSeconds)

        yield* db.transaction(
          Effect.gen(function* () {
            const bump = (bucketKey: string, windowMs: number) =>
              Effect.gen(function* () {
                const existing = yield* readBucket(bucketKey)
                if (!existing || existing.windowStartMs + existing.windowMs <= nowMs) {
                  yield* writeBucket(existing, {
                    bucketKey,
                    count: 1,
                    windowStartMs: nowMs,
                    windowMs,
                    updatedAtMs: nowMs
                  })
                } else {
                  yield* writeBucket(existing, {
                    bucketKey,
                    count: existing.count + 1,
                    windowStartMs: existing.windowStartMs,
                    windowMs: existing.windowMs,
                    updatedAtMs: nowMs
                  })
                }
              })
            yield* bump(shortKey, shortWindowMs)
            yield* bump(hourlyKey, hourlyWindowMs)
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    resetMagicVerify: (emailHash) => {
      const cleanHash = emailHash.trim().toLowerCase()
      return db.transaction(
        Effect.asVoid(
          db.exec(
            `DELETE FROM ${rateLimitsTableSql} WHERE ${q("bucket_key")} IN (?, ?)`,
            [`magic-verify-10m:${cleanHash}`, `magic-verify-fail:${cleanHash}`],
            { role: "write" }
          )
        ),
        { isolationLevel: "serializable", maxConflictRetries: 5 }
      )
    }
  }
}
