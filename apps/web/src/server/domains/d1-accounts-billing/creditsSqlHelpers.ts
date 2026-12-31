/**
 * Shared SQL Row & FIFO Balance Helpers for Domain D1 Credits (`creditsSqlHelpers.ts`).
 */
import { createHash } from "node:crypto"
import {
  type AccountUsageSummarySnapshot,
  classifyCreditGrantBucket,
  computeActiveBalanceFromRecords,
  type CreditBucketKind,
  type CreditLedgerEntrySnapshot,
  type CreditLedgerPage,
  type NetworkUsageSummarySnapshot,
  parseTeamCreditAccountId,
  type RawAccountBalanceRecord,
  type RawCreditGrantRecord,
  STARTER_GRANT_TYPE,
  STARTER_MAX_CLAIMS
} from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  type DbApi,
  DbError,
  type LiveQueryInvalidatorApi
} from "@openagentsinc/server-core/server"
import { Clock, Effect } from "effect"
import {
  accountBalancesTable,
  creditGrantsTable,
  creditLedgerTable,
  teamsTable
} from "../../db/catalogDomainsPart1.ts"
import { buildUpsertRowSql, encodeRowForSql } from "../../db/sqlCodec.ts"
import type {
  AccountCreditSummary,
  BumpStarterCreditsResult,
  ClaimGitHubStarterResult,
  CreditBalanceChangeEvent,
  CreditBalanceChangeListener,
  DeductCreditsResult,
  GitHubClaimCheck,
  GrantCreditsResult,
  GrantTeamCreditsResult,
  ModelDailyNetworkSpendSnapshot
} from "../../lib/creditLedgerTypes.ts"
import {
  d1Topics,
  decodeCatalogRow,
  scheduleAfterCommitInvalidation
} from "./dbRuntime.ts"

export interface ReserveCreditsResult {
  readonly ok: boolean
  readonly alreadyReserved: boolean
  readonly reservationId: string
  readonly reservedMicros: number
  readonly balanceUsdMicros: number
  readonly nearestExpiryMs: number | null
  readonly code?: string | undefined
  readonly message?: string | undefined
}

export interface SettleReservationResult {
  readonly ok: boolean
  readonly alreadySettled: boolean
  readonly reservationId: string
  readonly reservedMicros: number
  readonly settledMicros: number
  readonly refundedMicros: number
  readonly extraDeductedMicros: number
  readonly balanceUsdMicros: number
  readonly nearestExpiryMs: number | null
  readonly code?: string | undefined
  readonly message?: string | undefined
}

export interface RefundCreditsResult {
  readonly ok: boolean
  readonly alreadyRefunded: boolean
  readonly refundId: string
  readonly refundedMicros: number
  readonly balanceUsdMicros: number
  readonly nearestExpiryMs: number | null
  readonly code?: string | undefined
  readonly message?: string | undefined
}

export interface D1CreditsRepository {
  readonly enforceBalance: boolean
  readonly maxStarterClaims: number
  readonly subscribeBalanceChanges: (listener: CreditBalanceChangeListener) => () => void
  readonly seedInitialGrants: (
    grants: ReadonlyArray<RawCreditGrantRecord>
  ) => Effect.Effect<void, DbError>
  readonly getAccountSummary: (
    accountId: string,
    nowMs?: number | undefined
  ) => Effect.Effect<AccountCreditSummary, DbError>
  readonly checkGitHubClaimed: (githubUserId: string) => Effect.Effect<GitHubClaimCheck, DbError>
  readonly claimGitHubStarter: (input: {
    readonly accountId: string
    readonly githubUserId: string
    readonly githubLogin: string
    readonly githubCreatedAtMs: number
    readonly nowMs?: number | undefined
  }) => Effect.Effect<ClaimGitHubStarterResult, DbError>
  readonly bumpStarterCreditsTo100: (input?: {
    readonly dryRun?: boolean | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<BumpStarterCreditsResult, DbError>
  readonly grantCredits: (input: {
    readonly accountId: string
    readonly grantId: string
    readonly amountMicros: number
    readonly expiresAtMs: number
    readonly bucket?: CreditBucketKind | undefined
    readonly teamId?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly grantType?: string | undefined
    readonly reason?: string | undefined
    readonly githubUserId?: string | undefined
    readonly githubLogin?: string | undefined
    readonly allowedModels?: ReadonlyArray<string> | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<GrantCreditsResult, DbError>
  readonly grantTeamCredits: (input: {
    readonly teamId: string
    readonly grantId: string
    readonly amountMicros: number
    readonly expiresAtMs: number
    readonly bucket?: CreditBucketKind | undefined
    readonly grantType?: string | undefined
    readonly reason?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<GrantTeamCreditsResult, DbError>
  readonly deduct: (input: {
    readonly accountId: string
    readonly teamId?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly amountMicros: number
    readonly reason: string
    readonly nowMs?: number | undefined
    readonly model?: string | undefined
    readonly conversationId?: string | undefined
    readonly turnId?: string | undefined
    readonly idempotencyKey?: string | undefined
    readonly stopReason?: string | undefined
    readonly inputTokens?: number | undefined
    readonly outputTokens?: number | undefined
    readonly cachedTokens?: number | undefined
    readonly reasoningTokens?: number | undefined
    readonly skipSubscriptionBucket?: boolean | undefined
    readonly skipPaygBucket?: boolean | undefined
    readonly onlySubscriptionBucket?: boolean | undefined
  }) => Effect.Effect<DeductCreditsResult, DbError>
  readonly reserveCredits: (input: {
    readonly accountId: string
    readonly teamId?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly reservationId: string
    readonly amountMicros: number
    readonly reason: string
    readonly model?: string | undefined
    readonly conversationId?: string | undefined
    readonly expiresInMs?: number | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<ReserveCreditsResult, DbError>
  readonly settleReservation: (input: {
    readonly accountId: string
    readonly teamId?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly reservationId: string
    readonly actualMicros: number
    readonly reason?: string | undefined
    readonly model?: string | undefined
    readonly conversationId?: string | undefined
    readonly turnId?: string | undefined
    readonly stopReason?: string | undefined
    readonly inputTokens?: number | undefined
    readonly outputTokens?: number | undefined
    readonly cachedTokens?: number | undefined
    readonly reasoningTokens?: number | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<SettleReservationResult, DbError>
  readonly refundCredits: (input: {
    readonly accountId: string
    readonly teamId?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly refundId: string
    readonly amountMicros: number
    readonly reason: string
    readonly grantId?: string | undefined
    readonly expiresAtMs?: number | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<RefundCreditsResult, DbError>
  readonly listGrants: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<RawCreditGrantRecord>, DbError>
  readonly listLedgerEntries: (
    accountId: string,
    opts?: {
      readonly limit?: number | undefined
      readonly beforeMs?: number | undefined
    }
  ) => Effect.Effect<CreditLedgerPage, DbError>
  readonly getUsageSummary: (
    accountId: string,
    nowMs?: number | undefined,
    timeZone?: string | undefined
  ) => Effect.Effect<AccountUsageSummarySnapshot, DbError>
  readonly getNetworkUsageSummary: (
    nowMs?: number | undefined,
    timeZone?: string | undefined
  ) => Effect.Effect<NetworkUsageSummarySnapshot, DbError>
  readonly getModelDailyNetworkSpend: (
    model: string,
    nowMs?: number | undefined
  ) => Effect.Effect<ModelDailyNetworkSpendSnapshot, DbError>
  readonly retireSubscriptionGrants: (
    accountId: string,
    nowMs?: number | undefined
  ) => Effect.Effect<{ readonly retiredMicros: number; readonly retiredGrantCount: number }, DbError>
  readonly sumActorMonthlyDebitMicros: (
    accountId: string,
    actorAccountId: string,
    sinceMs: number
  ) => Effect.Effect<number, DbError>
}

export interface StoredGrantDoc extends RawCreditGrantRecord {
  readonly _id: string
  readonly _creationTime: number
}

export interface StoredBalanceDoc extends RawAccountBalanceRecord {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly paidMsat: number
}

export const computeEffectiveBalanceFromRows = (
  balanceDoc: StoredBalanceDoc | null | undefined,
  grants: ReadonlyArray<RawCreditGrantRecord>,
  nowMs: number
) => {
  const active = computeActiveBalanceFromRecords({
    balance: balanceDoc ?? null,
    grants,
    nowMs
  })
  const paidMicros =
    balanceDoc && balanceDoc.paidMsat >= 1000 ? Math.floor(balanceDoc.paidMsat / 1000) : 0
  return {
    totalUsdMicros: active.balanceUsdMicros + paidMicros,
    activePromoMicros: active.balanceUsdMicros,
    nearestExpiryMs: active.nearestExpiryMs,
    starterGrant: active.starterGrant,
    updatedMs: active.updatedMs
  }
}

export interface StoredLedgerDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly entryId: string
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly actorAccountId?: string | undefined
  readonly kind: "grant" | "debit"
  readonly deltaMicros: number
  readonly amountMicros: number
  readonly balanceAfterMicros: number
  readonly reason: string
  readonly model?: string | undefined
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
  readonly grantId?: string | undefined
  readonly stopReason?: string | undefined
  readonly inputTokens?: number | undefined
  readonly outputTokens?: number | undefined
  readonly cachedTokens?: number | undefined
  readonly reasoningTokens?: number | undefined
  readonly createdAtMs: number
}

export const DEFAULT_REFUND_EXPIRY_MS = 365 * 24 * 60 * 60 * 1000

export const safeNonNegInt = (v: number | undefined): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0

export const parseCountRow = (raw: unknown): number => {
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.trunc(raw) : 0
  if (typeof raw === "bigint") return Number(raw)
  if (typeof raw === "string") {
    const n = Number(raw.trim())
    return Number.isFinite(n) ? Math.trunc(n) : 0
  }
  return 0
}

export const deterministicLedgerRowId = (entryId: string): string =>
  entryId.length <= 160
    ? `cled:${entryId}`
    : `cled:${createHash("sha256").update(entryId).digest("hex").slice(0, 48)}`

export const isEligibleGrantForModel = (
  grant: RawCreditGrantRecord,
  model?: string | undefined
): boolean => {
  if (!grant.allowedModels || grant.allowedModels.length === 0) return true
  const norm = (model ?? "").trim().toLowerCase()
  if (norm.length === 0) return true
  return grant.allowedModels.some((allowed) => {
    const clean = allowed.trim().toLowerCase()
    return (
      clean.length > 0 &&
      (norm === clean || norm.endsWith(`/${clean}`) || clean.endsWith(`/${norm}`))
    )
  })
}

export const toLedgerSnapshot = (doc: StoredLedgerDoc): CreditLedgerEntrySnapshot => ({
  entryId: doc.entryId,
  accountId: doc.accountId,
  teamId: doc.teamId ?? null,
  actorAccountId: doc.actorAccountId ?? null,
  kind: doc.kind,
  deltaMicros: doc.deltaMicros,
  amountMicros: doc.amountMicros,
  balanceAfterMicros: doc.balanceAfterMicros,
  reason: doc.reason,
  model: doc.model ?? null,
  conversationId: doc.conversationId ?? null,
  turnId: doc.turnId ?? null,
  grantId: doc.grantId ?? null,
  stopReason: doc.stopReason ?? null,
  inputTokens: doc.inputTokens ?? 0,
  outputTokens: doc.outputTokens ?? 0,
  cachedTokens: doc.cachedTokens ?? 0,
  reasoningTokens: doc.reasoningTokens ?? 0,
  createdAtMs: doc.createdAtMs
})

export function makeCreditsSqlContext(options: {
  readonly db: DbApi
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  readonly enforceBalance?: boolean | undefined
  readonly maxStarterClaims?: number | undefined
  readonly requireExistingTeam?: boolean | undefined
}) {
  const { db, liveQueryInvalidator } = options
  const enforceBalance = options.enforceBalance === true
  const requireExistingTeam = options.requireExistingTeam ?? false
  const maxStarterClaims =
    typeof options.maxStarterClaims === "number" &&
    Number.isFinite(options.maxStarterClaims) &&
    options.maxStarterClaims > 0
      ? Math.trunc(options.maxStarterClaims)
      : STARTER_MAX_CLAIMS

  const q = db.quoteIdent
  const grantsSql = q(creditGrantsTable.sqlName)
  const balancesSql = q(accountBalancesTable.sqlName)
  const ledgerSql = q(creditLedgerTable.sqlName)
  const teamsSql = q(teamsTable.sqlName)
  const balanceListeners = new Set<CreditBalanceChangeListener>()

  const resolveNow = (explicit?: number | undefined): Effect.Effect<number> =>
    explicit !== undefined && Number.isFinite(explicit)
      ? Effect.succeed(Math.trunc(explicit))
      : Clock.currentTimeMillis

  const emitBalanceChangeAfterCommit = (
    event: CreditBalanceChangeEvent
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (event.prevBalanceMicros === event.nextBalanceMicros) return
      const topics = [d1Topics.accountCredits(event.accountId)]
      const teamId = parseTeamCreditAccountId(event.accountId)
      if (teamId) topics.push(d1Topics.team(teamId))
      yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, topics)
      if (balanceListeners.size > 0) {
        yield* db.observeTransaction((outcome) =>
          outcome === "committed"
            ? Effect.sync(() => {
                for (const listener of balanceListeners) {
                  try {
                    listener(event)
                  } catch (listenerErr) {
                    recordNonFatalError("creditsSqlHelpers.balanceListener", listenerErr)
                  }
                }
              })
            : Effect.void
        )
      }
    })

  const readAccountGrants = (accountId: string): Effect.Effect<Array<StoredGrantDoc>, DbError> =>
    db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${grantsSql} WHERE ${q("account_id")} = ?`,
        [accountId]
      )
      .pipe(
        Effect.map((rows) =>
          rows.map((r) => decodeCatalogRow<StoredGrantDoc>(creditGrantsTable, r))
        )
      )

  const readAccountBalance = (
    accountId: string
  ): Effect.Effect<StoredBalanceDoc | null, DbError> =>
    db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${balancesSql} WHERE ${q("account_id")} = ? LIMIT 1`,
        [accountId]
      )
      .pipe(
        Effect.map((rows) =>
          rows[0] ? decodeCatalogRow<StoredBalanceDoc>(accountBalancesTable, rows[0]) : null
        )
      )

  const countStarterGrants = (): Effect.Effect<number, DbError> =>
    db
      .query<Record<string, unknown>>(
        `SELECT COUNT(*) AS cnt FROM ${grantsSql} WHERE ${q("grant_type")} = ?`,
        [STARTER_GRANT_TYPE]
      )
      .pipe(Effect.map((rows) => parseCountRow(rows[0]?.["cnt"])))

  const writeGrantRow = (
    existingId: string | undefined,
    existingCreation: number | undefined,
    grant: RawCreditGrantRecord,
    nowMs: number
  ): Effect.Effect<void, DbError> => {
    const encoded = encodeRowForSql(
      creditGrantsTable,
      {
        _id: existingId ?? `cgrt:${grant.grantId}`,
        _creationTime: existingCreation ?? grant.grantedAtMs,
        grantId: grant.grantId,
        grantType: grant.grantType,
        accountId: grant.accountId,
        ...(grant.teamId !== undefined ? { teamId: grant.teamId } : {}),
        ...(grant.allowedModels !== undefined ? { allowedModels: [...grant.allowedModels] } : {}),
        githubUserId: grant.githubUserId,
        githubLogin: grant.githubLogin,
        initialMicros: Math.max(0, Math.trunc(grant.initialMicros)),
        remainingMicros: Math.max(0, Math.trunc(grant.remainingMicros)),
        grantedAtMs: Math.trunc(grant.grantedAtMs),
        expiresAtMs: Math.trunc(grant.expiresAtMs),
        updatedMs: Math.trunc(grant.updatedMs)
      },
      { dialect: db.dialect, nowMs }
    )
    const stmt = buildUpsertRowSql(creditGrantsTable, encoded, db.dialect)
    return Effect.asVoid(db.exec(stmt.sql, stmt.params, { role: "write" }))
  }

  const writeBalanceRow = (
    existing: StoredBalanceDoc | null,
    accountId: string,
    paidMsat: number,
    promoMicros: number,
    promoNearestExpiryMs: number | null,
    nowMs: number
  ): Effect.Effect<void, DbError> => {
    const encoded = encodeRowForSql(
      accountBalancesTable,
      {
        _id: existing?._id ?? `abal:${accountId}`,
        _creationTime: existing?._creationTime ?? nowMs,
        accountId,
        paidMsat: Math.max(0, Math.trunc(paidMsat)),
        promoMicros: Math.max(0, Math.trunc(promoMicros)),
        promoNearestExpiryMs,
        updatedMs: Math.trunc(nowMs)
      },
      { dialect: db.dialect, nowMs }
    )
    const stmt = buildUpsertRowSql(accountBalancesTable, encoded, db.dialect)
    return Effect.asVoid(db.exec(stmt.sql, stmt.params, { role: "write" }))
  }

  const writeLedgerRow = (entry: {
    readonly entryId: string
    readonly accountId: string
    readonly teamId?: string | null | undefined
    readonly actorAccountId?: string | null | undefined
    readonly kind: "grant" | "debit"
    readonly deltaMicros: number
    readonly amountMicros: number
    readonly balanceAfterMicros: number
    readonly reason: string
    readonly model?: string | null | undefined
    readonly conversationId?: string | null | undefined
    readonly turnId?: string | null | undefined
    readonly grantId?: string | null | undefined
    readonly stopReason?: string | null | undefined
    readonly inputTokens?: number | undefined
    readonly outputTokens?: number | undefined
    readonly cachedTokens?: number | undefined
    readonly reasoningTokens?: number | undefined
    readonly createdAtMs: number
  }): Effect.Effect<void, DbError> => {
    const encoded = encodeRowForSql(
      creditLedgerTable,
      {
        _id: deterministicLedgerRowId(entry.entryId),
        _creationTime: entry.createdAtMs,
        entryId: entry.entryId,
        accountId: entry.accountId,
        ...(entry.teamId ? { teamId: entry.teamId } : {}),
        ...(entry.actorAccountId ? { actorAccountId: entry.actorAccountId } : {}),
        kind: entry.kind,
        deltaMicros: Math.trunc(entry.deltaMicros),
        amountMicros: Math.max(0, Math.trunc(entry.amountMicros)),
        balanceAfterMicros: Math.max(0, Math.trunc(entry.balanceAfterMicros)),
        reason: entry.reason,
        ...(entry.model ? { model: entry.model } : {}),
        ...(entry.conversationId ? { conversationId: entry.conversationId } : {}),
        ...(entry.turnId ? { turnId: entry.turnId } : {}),
        ...(entry.grantId ? { grantId: entry.grantId } : {}),
        ...(entry.stopReason ? { stopReason: entry.stopReason } : {}),
        ...(entry.inputTokens && entry.inputTokens > 0 ? { inputTokens: entry.inputTokens } : {}),
        ...(entry.outputTokens && entry.outputTokens > 0
          ? { outputTokens: entry.outputTokens }
          : {}),
        ...(entry.cachedTokens && entry.cachedTokens > 0
          ? { cachedTokens: entry.cachedTokens }
          : {}),
        ...(entry.reasoningTokens && entry.reasoningTokens > 0
          ? { reasoningTokens: entry.reasoningTokens }
          : {}),
        createdAtMs: Math.trunc(entry.createdAtMs)
      },
      { dialect: db.dialect, nowMs: entry.createdAtMs }
    )
    const stmt = buildUpsertRowSql(creditLedgerTable, encoded, db.dialect)
    return Effect.asVoid(db.exec(stmt.sql, stmt.params, { role: "write" }))
  }

  const buildSummaryFromRows = (
    accountId: string,
    grants: ReadonlyArray<RawCreditGrantRecord>,
    balanceDoc: StoredBalanceDoc | null,
    starterUsed: number,
    nowMs: number,
    overrideUpdatedMs?: number | undefined
  ): AccountCreditSummary => {
    const active = computeEffectiveBalanceFromRows(balanceDoc, grants, nowMs)
    return {
      accountId,
      balanceUsdMicros: active.totalUsdMicros,
      starterClaimed: active.starterGrant !== null,
      starterGrant: active.starterGrant,
      starterClaimsUsed: starterUsed,
      starterClaimsCap: maxStarterClaims,
      starterCapReached: starterUsed >= maxStarterClaims,
      nearestExpiryMs: active.nearestExpiryMs,
      updatedMs: overrideUpdatedMs ?? (active.updatedMs || balanceDoc?.updatedMs || 0)
    }
  }

  const syncAccountBalanceInTx = (
    accountId: string,
    prevGrants: ReadonlyArray<RawCreditGrantRecord>,
    grants: ReadonlyArray<RawCreditGrantRecord>,
    existingBalance: StoredBalanceDoc | null,
    paidMsatOverride: number | undefined,
    starterUsed: number,
    nowMs: number
  ): Effect.Effect<
    { readonly prevBalanceMicros: number; readonly summary: AccountCreditSummary },
    DbError
  > =>
    Effect.gen(function* () {
      const prevBalanceMicros = computeEffectiveBalanceFromRows(
        existingBalance,
        prevGrants,
        nowMs
      ).totalUsdMicros
      const nextPaidMsat = Math.max(
        0,
        Math.trunc(paidMsatOverride ?? existingBalance?.paidMsat ?? 0)
      )
      const nextActive = computeEffectiveBalanceFromRows(
        {
          _id: existingBalance?._id ?? `abal:${accountId}`,
          _creationTime: existingBalance?._creationTime ?? nowMs,
          accountId,
          paidMsat: nextPaidMsat,
          promoMicros: 0,
          promoNearestExpiryMs: null,
          updatedMs: nowMs
        },
        grants,
        nowMs
      )
      yield* writeBalanceRow(
        existingBalance,
        accountId,
        nextPaidMsat,
        nextActive.activePromoMicros,
        nextActive.nearestExpiryMs,
        nowMs
      )
      const summary = buildSummaryFromRows(
        accountId,
        grants,
        {
          _id: existingBalance?._id ?? `abal:${accountId}`,
          _creationTime: existingBalance?._creationTime ?? nowMs,
          accountId,
          paidMsat: nextPaidMsat,
          promoMicros: nextActive.activePromoMicros,
          promoNearestExpiryMs: nextActive.nearestExpiryMs,
          updatedMs: nowMs
        },
        starterUsed,
        nowMs,
        nowMs
      )
      return { prevBalanceMicros, summary }
    })

  const bucketRank = (bucket: CreditBucketKind): number =>
    bucket === "promo" ? 0 : bucket === "subscription" ? 1 : 2

  const drainGrantsFifoInTx = (
    grants: ReadonlyArray<StoredGrantDoc>,
    existingBalance: StoredBalanceDoc | null,
    requestedMicros: number,
    nowMs: number,
    model?: string | undefined,
    drainOpts?: {
      readonly skipSubscriptionBucket?: boolean | undefined
      readonly skipPaygBucket?: boolean | undefined
      readonly onlySubscriptionBucket?: boolean | undefined
      readonly bucketOverrides?: ReadonlyMap<string, CreditBucketKind> | undefined
    }
  ): Effect.Effect<
    {
      readonly deductedMicros: number
      readonly debitedByBucket: {
        readonly promoMicros: number
        readonly subscriptionMicros: number
        readonly paygMicros: number
      }
      readonly nextGrants: ReadonlyArray<StoredGrantDoc>
      readonly nextPaidMsat: number
    },
    DbError
  > =>
    Effect.gen(function* () {
      const bucketOf = (g: StoredGrantDoc): CreditBucketKind =>
        classifyCreditGrantBucket(g.grantType, drainOpts?.bucketOverrides?.get(g.grantId) ?? g.bucket)

      const sortedActive = grants
        .filter((g) => {
          if (nowMs >= g.expiresAtMs || g.remainingMicros <= 0 || !isEligibleGrantForModel(g, model)) {
            return false
          }
          const b = bucketOf(g)
          if (drainOpts?.onlySubscriptionBucket) return b === "subscription"
          if (drainOpts?.skipSubscriptionBucket && b === "subscription") return false
          if (drainOpts?.skipPaygBucket && b === "payg") return false
          return true
        })
        .sort(
          (a, b) =>
            bucketRank(bucketOf(a)) - bucketRank(bucketOf(b)) ||
            a.expiresAtMs - b.expiresAtMs ||
            a.grantedAtMs - b.grantedAtMs
        )

      let remainingToTake = Math.max(0, Math.trunc(requestedMicros))
      let deducted = 0
      let promoDebited = 0
      let subDebited = 0
      let paygDebited = 0
      const updatedByGrantId = new Map<string, StoredGrantDoc>()

      for (const g of sortedActive) {
        if (remainingToTake <= 0) break
        const take = Math.min(g.remainingMicros, remainingToTake)
        if (take > 0) {
          const updated: StoredGrantDoc = {
            ...g,
            remainingMicros: g.remainingMicros - take,
            updatedMs: nowMs
          }
          updatedByGrantId.set(g.grantId, updated)
          yield* writeGrantRow(g._id, g._creationTime, updated, nowMs)
          remainingToTake -= take
          deducted += take
          const b = bucketOf(g)
          if (b === "promo") promoDebited += take
          else if (b === "subscription") subDebited += take
          else paygDebited += take
        }
      }

      let nextPaidMsat = Math.max(0, existingBalance?.paidMsat ?? 0)
      if (
        remainingToTake > 0 &&
        nextPaidMsat >= 1000 &&
        !drainOpts?.onlySubscriptionBucket &&
        !drainOpts?.skipPaygBucket
      ) {
        const availablePaidMicros = Math.floor(nextPaidMsat / 1000)
        const paidTake = Math.min(availablePaidMicros, remainingToTake)
        if (paidTake > 0) {
          nextPaidMsat -= paidTake * 1000
          remainingToTake -= paidTake
          deducted += paidTake
          paygDebited += paidTake
        }
      }

      return {
        deductedMicros: deducted,
        debitedByBucket: {
          promoMicros: promoDebited,
          subscriptionMicros: subDebited,
          paygMicros: paygDebited
        },
        nextGrants: grants.map((g) => updatedByGrantId.get(g.grantId) ?? g),
        nextPaidMsat
      }
    })

  const restoreRefundToGrantsInTx = (
    billingAccountId: string,
    teamId: string | undefined,
    grants: ReadonlyArray<StoredGrantDoc>,
    refundId: string,
    amountMicros: number,
    targetGrantId: string | undefined,
    expiresAtMs: number,
    nowMs: number
  ): Effect.Effect<ReadonlyArray<StoredGrantDoc>, DbError> =>
    Effect.gen(function* () {
      let toRestore = Math.max(0, Math.trunc(amountMicros))
      if (toRestore <= 0) return grants

      const updatedByGrantId = new Map<string, StoredGrantDoc>()
      const candidates = [...grants]
        .filter((g) => nowMs < g.expiresAtMs && g.remainingMicros < g.initialMicros)
        .sort((a, b) => {
          if (targetGrantId && a.grantId === targetGrantId) return -1
          if (targetGrantId && b.grantId === targetGrantId) return 1
          return b.expiresAtMs - a.expiresAtMs
        })

      for (const g of candidates) {
        if (toRestore <= 0) break
        const headroom = Math.max(0, g.initialMicros - g.remainingMicros)
        const addBack = Math.min(headroom, toRestore)
        if (addBack > 0) {
          const updated: StoredGrantDoc = {
            ...g,
            remainingMicros: g.remainingMicros + addBack,
            updatedMs: nowMs
          }
          updatedByGrantId.set(g.grantId, updated)
          yield* writeGrantRow(g._id, g._creationTime, updated, nowMs)
          toRestore -= addBack
        }
      }

      const nextList: Array<StoredGrantDoc> = grants.map(
        (g) => updatedByGrantId.get(g.grantId) ?? g
      )
      if (toRestore > 0) {
        const overflowGrantId = `rfnd:${refundId}`
        const overflowGrant: StoredGrantDoc = {
          _id: `cgrt:${overflowGrantId}`,
          _creationTime: nowMs,
          grantId: overflowGrantId,
          grantType: "refund_credit",
          accountId: billingAccountId,
          ...(teamId ? { teamId } : {}),
          githubUserId: "",
          githubLogin: "",
          initialMicros: toRestore,
          remainingMicros: toRestore,
          grantedAtMs: nowMs,
          expiresAtMs: Math.max(nowMs + 60_000, expiresAtMs),
          updatedMs: nowMs
        }
        yield* writeGrantRow(overflowGrant._id, nowMs, overflowGrant, nowMs)
        nextList.push(overflowGrant)
      }
      return nextList
    })

  return {
    db,
    q,
    grantsSql,
    balancesSql,
    ledgerSql,
    teamsSql,
    enforceBalance,
    requireExistingTeam,
    maxStarterClaims,
    balanceListeners,
    resolveNow,
    emitBalanceChangeAfterCommit,
    readAccountGrants,
    readAccountBalance,
    countStarterGrants,
    writeGrantRow,
    writeBalanceRow,
    writeLedgerRow,
    buildSummaryFromRows,
    syncAccountBalanceInTx,
    drainGrantsFifoInTx,
    restoreRefundToGrantsInTx
  }
}

export type CreditsSqlContext = ReturnType<typeof makeCreditsSqlContext>
