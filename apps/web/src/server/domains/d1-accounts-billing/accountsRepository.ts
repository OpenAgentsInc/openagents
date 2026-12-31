/**
 * Domain D1 Accounts, Profiles, Balances, Devices & Referral Stats SQL Repository.
 */
import type { BillingAddress } from "@openagentsinc/shared/billing.ts"
import { parseTeamCreditAccountId } from "@openagentsinc/shared/credits.ts"
import type { GatewayPromptCacheMode } from "@openagentsinc/shared/mesh.ts"
import type {
  AccountPlan,
  EncryptionTier,
  OfflineSyncPreference
} from "@openagentsinc/shared/mode.ts"
import {
  type DbApi,
  DbError,
  type LiveQueryInvalidatorApi
} from "@openagentsinc/server-core/server"
import { Clock, Data, Effect } from "effect"
import {
  accountBalancesTable,
  accountsTable,
  devicesTable,
  referralStatsTable,
  teamMembersTable
} from "../../db/catalogDomainsPart1.ts"
import { buildUpsertRowSql, encodeRowForSql } from "../../db/sqlCodec.ts"
import type {
  AccountBillingProfileRecord,
  UpdateAccountBillingProfileInput
} from "../../lib/creditLedgerTypes.ts"
import {
  d1Topics,
  decodeCatalogRow,
  scheduleAfterCommitInvalidation
} from "./dbRuntime.ts"

export class D1AccountAccessError extends Data.TaggedError("D1AccountAccessError")<{
  readonly status: number
  readonly message: string
}> {}

export type D1AccountPlan = AccountPlan | "free"

export interface AccountRowDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly email?: string | undefined
  readonly displayName?: string | undefined
  readonly avatarUrl?: string | undefined
  readonly workosOrgId?: string | undefined
  readonly plan?: D1AccountPlan | undefined
  readonly offlineSyncPreference?: OfflineSyncPreference | undefined
  readonly preferences?: {
    readonly defaultModel?: string | undefined
    readonly theme?: "dark" | "light" | "system" | undefined
    readonly sidebarOpen?: boolean | undefined
  } | undefined
  readonly billingEmail?: string | null | undefined
  readonly billingAddress?: BillingAddress | null | undefined
  readonly stripeCustomerId?: string | undefined
  readonly monthlyBudgetUsdMicros?: number | null | undefined
  readonly zdrPreferred?: boolean | undefined
  readonly encryptionTier?: EncryptionTier | undefined
  readonly promptCacheMode?: GatewayPromptCacheMode | undefined
  readonly updatedMs: number
}

export interface DeviceRowDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly deviceId: string
  readonly name: string
  readonly platform: string
  readonly kemPublicKeyB64?: string | undefined
  readonly sigPublicKeyB64?: string | undefined
  readonly status?: "active" | "pending_approval" | "revoked" | undefined
  readonly approvedByDeviceId?: string | undefined
  readonly approvalSig?: string | undefined
  readonly lastCommittedDeviceOpSeq?: number | undefined
  readonly revokedAtMs?: number | undefined
  readonly lastSyncMs: number
  readonly createdMs: number
}

export interface ReferralStatsRowDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly code: string
  readonly vanityHandle?: string | undefined
  readonly pendingCount: number
  readonly activatedCount: number
  readonly earnedMicros: number
  readonly kickbackMicros: number
  readonly updatedMs: number
}

export interface AccountBalanceSnapshot {
  readonly accountId: string
  readonly paidMsat: number
  readonly promoMicros: number
  readonly promoNearestExpiryMs: number | null
  readonly updatedMs: number
}

export interface D1AccountsRepository {
  readonly me: (accountId: string) => Effect.Effect<AccountRowDoc | null, DbError>
  readonly getAccountProfile: (
    accountId: string
  ) => Effect.Effect<AccountBillingProfileRecord | null, DbError>
  readonly upsertProfile: (input: {
    readonly accountId: string
    readonly email?: string | undefined
    readonly displayName?: string | undefined
    readonly avatarUrl?: string | undefined
    readonly workosOrgId?: string | undefined
    readonly plan?: D1AccountPlan | undefined
    readonly offlineSyncPreference?: OfflineSyncPreference | undefined
    readonly preferences?: AccountRowDoc["preferences"]
    readonly updatedMs?: number | undefined
  }) => Effect.Effect<string, DbError>
  readonly updateAccountProfile: (
    input: UpdateAccountBillingProfileInput
  ) => Effect.Effect<AccountBillingProfileRecord, DbError>
  readonly registerDevice: (input: {
    readonly accountId: string
    readonly deviceId: string
    readonly name: string
    readonly platform: string
    readonly nowMs?: number | undefined
  }) => Effect.Effect<string, DbError>
  readonly listDevices: (accountId: string) => Effect.Effect<ReadonlyArray<DeviceRowDoc>, DbError>
  readonly getReferralStats: (accountId: string) => Effect.Effect<ReferralStatsRowDoc, DbError>
  readonly upsertReferralStats: (input: {
    readonly accountId: string
    readonly code?: string | undefined
    readonly vanityHandle?: string | undefined
    readonly pendingCount?: number | undefined
    readonly activatedCount?: number | undefined
    readonly earnedMicros?: number | undefined
    readonly kickbackMicros?: number | undefined
    readonly nowMs?: number | undefined
    readonly updatedMs?: number | undefined
  }) => Effect.Effect<ReferralStatsRowDoc, DbError>
  readonly getBalance: (
    callerAccountId: string,
    targetAccountId?: string | undefined
  ) => Effect.Effect<AccountBalanceSnapshot, DbError | D1AccountAccessError>
  readonly upsertBalance: (input: {
    readonly accountId: string
    readonly paidMsat: number
    readonly promoMicros: number
    readonly promoNearestExpiryMs: number | null
    readonly updatedMs?: number | undefined
  }) => Effect.Effect<{ readonly ok: true }, DbError>
}

export const deriveDefaultReferralCode = (accountId: string): string => {
  const clean = accountId.replace(/^acct_/, "").replace(/[^a-z0-9]/gi, "").toLowerCase()
  return `oa-${clean.slice(0, 8) || "builder"}`
}

const toBillingProfileRecord = (doc: AccountRowDoc): AccountBillingProfileRecord => ({
  accountId: doc.accountId,
  ...(doc.email !== undefined ? { email: doc.email } : {}),
  ...(doc.displayName !== undefined ? { displayName: doc.displayName } : {}),
  ...(doc.plan !== undefined && doc.plan !== "free" ? { plan: doc.plan } : {}),
  ...(doc.billingEmail !== undefined ? { billingEmail: doc.billingEmail } : {}),
  ...(doc.billingAddress !== undefined ? { billingAddress: doc.billingAddress } : {}),
  ...(doc.stripeCustomerId !== undefined ? { stripeCustomerId: doc.stripeCustomerId } : {}),
  ...(doc.monthlyBudgetUsdMicros !== undefined
    ? { monthlyBudgetUsdMicros: doc.monthlyBudgetUsdMicros }
    : {}),
  ...(doc.zdrPreferred !== undefined ? { zdrPreferred: doc.zdrPreferred } : {}),
  ...(doc.encryptionTier !== undefined ? { encryptionTier: doc.encryptionTier } : {}),
  ...(doc.offlineSyncPreference !== undefined
    ? { offlineSyncPreference: doc.offlineSyncPreference }
    : {}),
  ...(doc.promptCacheMode !== undefined ? { promptCacheMode: doc.promptCacheMode } : {}),
  updatedMs: doc.updatedMs
})

export function makeD1AccountsRepository(options: {
  readonly db: DbApi
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
}): D1AccountsRepository {
  const { db, liveQueryInvalidator } = options
  const q = db.quoteIdent
  const accountsSql = q(accountsTable.sqlName)
  const balancesSql = q(accountBalancesTable.sqlName)
  const devicesSql = q(devicesTable.sqlName)
  const referralsSql = q(referralStatsTable.sqlName)
  const teamMembersSql = q(teamMembersTable.sqlName)

  const readAccountByAccountId = (accountId: string): Effect.Effect<AccountRowDoc | null, DbError> =>
    db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${accountsSql} WHERE ${q("account_id")} = ? LIMIT 1`,
        [accountId]
      )
      .pipe(
        Effect.map((rows) =>
          rows[0] ? decodeCatalogRow<AccountRowDoc>(accountsTable, rows[0]) : null
        )
      )

  return {
    me: (accountId) => readAccountByAccountId(accountId),

    getAccountProfile: (accountId) =>
      readAccountByAccountId(accountId).pipe(
        Effect.map((doc) => (doc ? toBillingProfileRecord(doc) : null))
      ),

    upsertProfile: (input) =>
      Effect.gen(function* () {
        const nowMs = input.updatedMs ?? (yield* Clock.currentTimeMillis)
        return yield* db.transaction(
          Effect.gen(function* () {
            const existing = yield* readAccountByAccountId(input.accountId)
            const resolvedId = existing?._id ?? `acct:${input.accountId}`
            const merged: Record<string, unknown> = {
              ...(existing ?? {}),
              _id: resolvedId,
              _creationTime: existing?._creationTime ?? nowMs,
              accountId: input.accountId,
              ...(input.email !== undefined ? { email: input.email } : {}),
              ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
              ...(input.avatarUrl !== undefined ? { avatarUrl: input.avatarUrl } : {}),
              ...(input.workosOrgId !== undefined ? { workosOrgId: input.workosOrgId } : {}),
              plan: input.plan ?? existing?.plan ?? "free",
              ...(input.offlineSyncPreference !== undefined
                ? { offlineSyncPreference: input.offlineSyncPreference }
                : {}),
              ...(input.preferences !== undefined ? { preferences: input.preferences } : {}),
              updatedMs: nowMs
            }
            const encoded = encodeRowForSql(accountsTable, merged, {
              dialect: db.dialect,
              nowMs
            })
            const stmt = buildUpsertRowSql(accountsTable, encoded, db.dialect)
            yield* db.exec(stmt.sql, stmt.params, { role: "write" })
            yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
              d1Topics.accountMe(input.accountId)
            ])
            return resolvedId
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    updateAccountProfile: (input) =>
      Effect.gen(function* () {
        const nowMs = input.updatedMs ?? (yield* Clock.currentTimeMillis)
        return yield* db.transaction(
          Effect.gen(function* () {
            const existing = yield* readAccountByAccountId(input.accountId)
            const resolvedId = existing?._id ?? `acct:${input.accountId}`
            const merged: AccountRowDoc = {
              _id: resolvedId,
              _creationTime: existing?._creationTime ?? nowMs,
              accountId: input.accountId,
              ...(input.email !== undefined
                ? { email: input.email }
                : existing?.email !== undefined
                  ? { email: existing.email }
                  : {}),
              ...(input.displayName !== undefined
                ? { displayName: input.displayName }
                : existing?.displayName !== undefined
                  ? { displayName: existing.displayName }
                  : {}),
              ...(existing?.avatarUrl !== undefined ? { avatarUrl: existing.avatarUrl } : {}),
              ...(existing?.workosOrgId !== undefined
                ? { workosOrgId: existing.workosOrgId }
                : {}),
              plan: existing?.plan ?? "free",
              ...(input.offlineSyncPreference !== undefined
                ? { offlineSyncPreference: input.offlineSyncPreference }
                : existing?.offlineSyncPreference !== undefined
                  ? { offlineSyncPreference: existing.offlineSyncPreference }
                  : {}),
              ...(existing?.preferences !== undefined
                ? { preferences: existing.preferences }
                : {}),
              ...(input.billingEmail !== undefined
                ? { billingEmail: input.billingEmail }
                : existing?.billingEmail !== undefined
                  ? { billingEmail: existing.billingEmail }
                  : {}),
              ...(input.billingAddress !== undefined
                ? { billingAddress: input.billingAddress }
                : existing?.billingAddress !== undefined
                  ? { billingAddress: existing.billingAddress }
                  : {}),
              ...(input.stripeCustomerId !== undefined
                ? { stripeCustomerId: input.stripeCustomerId }
                : existing?.stripeCustomerId !== undefined
                  ? { stripeCustomerId: existing.stripeCustomerId }
                  : {}),
              ...(input.monthlyBudgetUsdMicros !== undefined
                ? { monthlyBudgetUsdMicros: input.monthlyBudgetUsdMicros }
                : existing?.monthlyBudgetUsdMicros !== undefined
                  ? { monthlyBudgetUsdMicros: existing.monthlyBudgetUsdMicros }
                  : {}),
              ...(input.zdrPreferred !== undefined
                ? { zdrPreferred: input.zdrPreferred }
                : existing?.zdrPreferred !== undefined
                  ? { zdrPreferred: existing.zdrPreferred }
                  : {}),
              ...(input.encryptionTier !== undefined
                ? { encryptionTier: input.encryptionTier }
                : existing?.encryptionTier !== undefined
                  ? { encryptionTier: existing.encryptionTier }
                  : {}),
              ...(input.promptCacheMode !== undefined
                ? { promptCacheMode: input.promptCacheMode }
                : existing?.promptCacheMode !== undefined
                  ? { promptCacheMode: existing.promptCacheMode }
                  : {}),
              updatedMs: nowMs
            }
            const encoded = encodeRowForSql(
              accountsTable,
              merged as unknown as Record<string, unknown>,
              { dialect: db.dialect, nowMs }
            )
            const stmt = buildUpsertRowSql(accountsTable, encoded, db.dialect)
            yield* db.exec(stmt.sql, stmt.params, { role: "write" })
            yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
              d1Topics.accountMe(input.accountId)
            ])
            return toBillingProfileRecord(merged)
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    registerDevice: (input) =>
      Effect.gen(function* () {
        const nowMs = input.nowMs ?? (yield* Clock.currentTimeMillis)
        return yield* db.transaction(
          Effect.gen(function* () {
            const rows = yield* db.query<Record<string, unknown>>(
              `SELECT * FROM ${devicesSql} WHERE ${q("account_id")} = ? AND ${q("device_id")} = ? LIMIT 1`,
              [input.accountId, input.deviceId]
            )
            const existing = rows[0]
              ? decodeCatalogRow<DeviceRowDoc>(devicesTable, rows[0])
              : null
            const resolvedId = existing?._id ?? `dev:${input.accountId}:${input.deviceId}`
            const encoded = encodeRowForSql(
              devicesTable,
              {
                ...(existing ?? {}),
                _id: resolvedId,
                _creationTime: existing?._creationTime ?? nowMs,
                accountId: input.accountId,
                deviceId: input.deviceId,
                name: input.name,
                platform: input.platform,
                lastSyncMs: nowMs,
                createdMs: existing?.createdMs ?? nowMs
              },
              { dialect: db.dialect, nowMs }
            )
            const stmt = buildUpsertRowSql(devicesTable, encoded, db.dialect)
            yield* db.exec(stmt.sql, stmt.params, { role: "write" })
            yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
              d1Topics.accountMe(input.accountId)
            ])
            return resolvedId
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    listDevices: (accountId) =>
      db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${devicesSql} WHERE ${q("account_id")} = ? ORDER BY ${q("last_sync_ms")} DESC`,
          [accountId]
        )
        .pipe(
          Effect.map((rows) => rows.map((r) => decodeCatalogRow<DeviceRowDoc>(devicesTable, r)))
        ),

    getReferralStats: (accountId) =>
      db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${referralsSql} WHERE ${q("account_id")} = ? LIMIT 1`,
          [accountId]
        )
        .pipe(
          Effect.map((rows) => {
            if (rows[0]) {
              return decodeCatalogRow<ReferralStatsRowDoc>(referralStatsTable, rows[0])
            }
            return {
              _id: `refs:${accountId}`,
              _creationTime: 0,
              accountId,
              code: deriveDefaultReferralCode(accountId),
              pendingCount: 0,
              activatedCount: 0,
              earnedMicros: 0,
              kickbackMicros: 0,
              updatedMs: 0
            }
          })
        ),

    upsertReferralStats: (input) =>
      Effect.gen(function* () {
        const nowMs = input.updatedMs ?? input.nowMs ?? (yield* Clock.currentTimeMillis)
        return yield* db.transaction(
          Effect.gen(function* () {
            const rows = yield* db.query<Record<string, unknown>>(
              `SELECT * FROM ${referralsSql} WHERE ${q("account_id")} = ? LIMIT 1`,
              [input.accountId]
            )
            const existing = rows[0]
              ? decodeCatalogRow<ReferralStatsRowDoc>(referralStatsTable, rows[0])
              : null
            if (existing && existing.updatedMs > nowMs) {
              return existing
            }
            const resolvedId = existing?._id ?? `refs:${input.accountId}`
            const next: ReferralStatsRowDoc = {
              _id: resolvedId,
              _creationTime: existing?._creationTime ?? nowMs,
              accountId: input.accountId,
              code: input.code ?? existing?.code ?? deriveDefaultReferralCode(input.accountId),
              ...(input.vanityHandle !== undefined
                ? { vanityHandle: input.vanityHandle }
                : existing?.vanityHandle !== undefined
                  ? { vanityHandle: existing.vanityHandle }
                  : {}),
              pendingCount: input.pendingCount ?? existing?.pendingCount ?? 0,
              activatedCount: input.activatedCount ?? existing?.activatedCount ?? 0,
              earnedMicros: input.earnedMicros ?? existing?.earnedMicros ?? 0,
              kickbackMicros: input.kickbackMicros ?? existing?.kickbackMicros ?? 0,
              updatedMs: nowMs
            }
            const encoded = encodeRowForSql(
              referralStatsTable,
              next as unknown as Record<string, unknown>,
              { dialect: db.dialect, nowMs }
            )
            const stmt = buildUpsertRowSql(referralStatsTable, encoded, db.dialect)
            yield* db.exec(stmt.sql, stmt.params, { role: "write" })
            yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
              d1Topics.accountMe(input.accountId)
            ])
            return next
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    getBalance: (callerAccountId, targetAccountId) =>
      Effect.gen(function* () {
        const target =
          targetAccountId && targetAccountId.trim().length > 0
            ? targetAccountId.trim()
            : callerAccountId
        if (target !== callerAccountId) {
          const teamId = parseTeamCreditAccountId(target)
          if (!teamId) {
            return yield* Effect.fail(
              new D1AccountAccessError({
                status: 403,
                message: "Forbidden: cannot read another account's balance."
              })
            )
          }
          const mRows = yield* db.query<Record<string, unknown>>(
            `SELECT ${q("id")} FROM ${teamMembersSql} WHERE ${q("team_id")} = ? AND ${q("account_id")} = ? LIMIT 1`,
            [teamId, callerAccountId]
          )
          if (!mRows[0]) {
            return yield* Effect.fail(
              new D1AccountAccessError({
                status: 403,
                message: "Forbidden: caller is not a member of this team."
              })
            )
          }
        }
        const rows = yield* db.query<Record<string, unknown>>(
          `SELECT * FROM ${balancesSql} WHERE ${q("account_id")} = ? LIMIT 1`,
          [target]
        )
        if (!rows[0]) {
          return {
            accountId: target,
            paidMsat: 0,
            promoMicros: 0,
            promoNearestExpiryMs: null,
            updatedMs: 0
          }
        }
        const doc = decodeCatalogRow<{
          readonly _id: string
          readonly _creationTime: number
          readonly accountId: string
          readonly paidMsat: number
          readonly promoMicros: number
          readonly promoNearestExpiryMs: number | null
          readonly updatedMs: number
        }>(accountBalancesTable, rows[0])
        return {
          accountId: doc.accountId,
          paidMsat: doc.paidMsat,
          promoMicros: doc.promoMicros,
          promoNearestExpiryMs: doc.promoNearestExpiryMs,
          updatedMs: doc.updatedMs
        }
      }),

    upsertBalance: (input) =>
      Effect.gen(function* () {
        const nowMs = input.updatedMs ?? (yield* Clock.currentTimeMillis)
        return yield* db.transaction(
          Effect.gen(function* () {
            const rows = yield* db.query<Record<string, unknown>>(
              `SELECT * FROM ${balancesSql} WHERE ${q("account_id")} = ? LIMIT 1`,
              [input.accountId]
            )
            if (rows[0]) {
              const existingDoc = decodeCatalogRow<{
                readonly _id: string
                readonly _creationTime: number
                readonly accountId: string
                readonly paidMsat: number
                readonly promoMicros: number
                readonly promoNearestExpiryMs: number | null
                readonly updatedMs: number
              }>(accountBalancesTable, rows[0])
              if (existingDoc.updatedMs > nowMs) {
                return { ok: true as const }
              }
            }
            const existingId = rows[0] ? String(rows[0]["id"]) : `abal:${input.accountId}`
            const existingCreation = rows[0]
              ? Number(rows[0]["created_at_ms"] ?? nowMs)
              : nowMs
            const encoded = encodeRowForSql(
              accountBalancesTable,
              {
                _id: existingId,
                _creationTime: existingCreation,
                accountId: input.accountId,
                paidMsat: Math.max(0, Math.trunc(input.paidMsat)),
                promoMicros: Math.max(0, Math.trunc(input.promoMicros)),
                promoNearestExpiryMs: input.promoNearestExpiryMs,
                updatedMs: nowMs
              },
              { dialect: db.dialect, nowMs }
            )
            const stmt = buildUpsertRowSql(accountBalancesTable, encoded, db.dialect)
            yield* db.exec(stmt.sql, stmt.params, { role: "write" })
            yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
              d1Topics.accountCredits(input.accountId)
            ])
            return { ok: true as const }
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      })
  }
}
