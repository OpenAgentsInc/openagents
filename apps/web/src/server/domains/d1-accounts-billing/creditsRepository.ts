/**
 * Domain D1 SERIALIZABLE USD Credit Ledger SQL Repository (`creditsRepository.ts`).
 */
import {
  AGENT_GITHUB_GRANT_TYPE,
  classifyCreditGrantBucket,
  type CreditBucketKind,
  evaluateGitHubAccountAge,
  isNonExpiringGrant,
  isStarterGrantType,
  LEGACY_STARTER_100_GRANT_TYPE,
  LEGACY_STARTER_GRANT_TYPE,
  PAYG_NEVER_EXPIRES_AT_MS,
  parseTeamCreditAccountId,
  resolveBillingAccountId,
  STARTER_CREDIT_EXPIRY_MS,
  STARTER_CREDIT_MICROS,
  STARTER_GRANT_TYPE,
  starterGitHubGrantId,
  teamCreditAccountId
} from "@openagentsinc/shared/credits.ts"
import type { DbApi, DbError, LiveQueryInvalidatorApi } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import { creditGrantsTable, creditLedgerTable } from "../../db/catalogDomainsPart1.ts"
import {
  emptyAccountCreditSummary,
  type AccountCreditSummary,
  type BumpStarterCreditsAccountResult
} from "../../lib/creditLedgerTypes.ts"
import { makeCreditsReservationMethods } from "./creditsReservations.ts"
import {
  makeCreditsSqlContext,
  parseCountRow,
  safeNonNegInt,
  toLedgerSnapshot,
  type D1CreditsRepository,
  type RefundCreditsResult,
  type ReserveCreditsResult,
  type SettleReservationResult,
  type StoredGrantDoc,
  type StoredLedgerDoc
} from "./creditsSqlHelpers.ts"
import { decodeCatalogRow } from "./dbRuntime.ts"
import {
  buildDebitRollupDeltas,
  buildGrantRollupDeltas,
  queryAccountUsageSummary,
  queryModelDailyNetworkSpend,
  queryNetworkUsageSummary,
  upsertRollupDeltasInTx
} from "./rollupHelpers.ts"

export type {
  D1CreditsRepository,
  RefundCreditsResult,
  ReserveCreditsResult,
  SettleReservationResult
}

export function makeD1CreditsRepository(options: {
  readonly db: DbApi
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  readonly enforceBalance?: boolean | undefined
  readonly maxStarterClaims?: number | undefined
  readonly requireExistingTeam?: boolean | undefined
}): D1CreditsRepository {
  const ctx = makeCreditsSqlContext(options)
  const { db, q, grantsSql, ledgerSql, teamsSql } = ctx
  let localLedgerSeq = 0
  const grantBucketOverrides = new Map<string, CreditBucketKind>()

  const getAccountSummaryImpl = (
    accountId: string,
    explicitNowMs?: number | undefined
  ): Effect.Effect<AccountCreditSummary, DbError> =>
    Effect.gen(function* () {
      const cleanAccount = accountId.trim()
      const nowMs = yield* ctx.resolveNow(explicitNowMs)
      if (!cleanAccount) {
        return emptyAccountCreditSummary(cleanAccount, ctx.maxStarterClaims)
      }
      const [grants, balanceDoc, starterUsed] = yield* db.transaction(
        Effect.all([
          ctx.readAccountGrants(cleanAccount),
          ctx.readAccountBalance(cleanAccount),
          ctx.countStarterGrants()
        ]),
        { readOnly: true }
      )
      return ctx.buildSummaryFromRows(cleanAccount, grants, balanceDoc, starterUsed, nowMs)
    })

  const grantCreditsImpl: D1CreditsRepository["grantCredits"] = (input) =>
    Effect.gen(function* () {
      const nowMs = yield* ctx.resolveNow(input.nowMs)
      const resolvedTeamId =
        (input.teamId ?? "").trim() || (parseTeamCreditAccountId(input.accountId) ?? "")
      const cleanAccount =
        resolvedTeamId.length > 0
          ? teamCreditAccountId(resolvedTeamId)
          : input.accountId.trim()
      const cleanGrantId = input.grantId.trim()
      const micros = Number.isFinite(input.amountMicros) ? Math.trunc(input.amountMicros) : 0
      const rawExpiry = Number.isFinite(input.expiresAtMs) ? Math.trunc(input.expiresAtMs) : 0
      const cleanType = (input.grantType ?? "").trim() || "manual_grant"
      const expiry =
        rawExpiry <= 0 &&
        (input.bucket === "payg" || isNonExpiringGrant({ grantType: cleanType, expiresAtMs: rawExpiry }))
          ? PAYG_NEVER_EXPIRES_AT_MS
          : rawExpiry
      const cleanReason = (input.reason ?? "").trim() || cleanType
      const cleanGhId = (input.githubUserId ?? "").trim()
      const cleanGhLogin = (input.githubLogin ?? "").trim()

      if (!cleanAccount || !cleanGrantId || micros <= 0 || expiry <= nowMs) {
        const status = yield* getAccountSummaryImpl(cleanAccount, nowMs)
        return {
          ok: false,
          alreadyGranted: false,
          grantId: cleanGrantId,
          amountMicros: Math.max(0, micros),
          expiresAtMs: Math.max(0, expiry),
          code: "invalid_grant",
          message: "accountId, grantId, positive amountMicros, and future expiresAtMs are required.",
          status
        }
      }
      if (
        isStarterGrantType(cleanType) ||
        cleanType === LEGACY_STARTER_GRANT_TYPE ||
        cleanType === LEGACY_STARTER_100_GRANT_TYPE ||
        cleanType.startsWith("starter_github") ||
        cleanType.startsWith("github_starter")
      ) {
        const status = yield* getAccountSummaryImpl(cleanAccount, nowMs)
        return {
          ok: false,
          alreadyGranted: false,
          grantId: cleanGrantId,
          amountMicros: micros,
          expiresAtMs: expiry,
          code: "reserved_grant_type",
          message: "Starter credit grant types are disabled.",
          status
        }
      }

      return yield* db.transaction(
        Effect.gen(function* () {
          const existingByIdRows = yield* db.query<Record<string, unknown>>(
            `SELECT * FROM ${grantsSql} WHERE ${q("grant_id")} = ? LIMIT 1`,
            [cleanGrantId]
          )
          if (existingByIdRows[0]) {
            const matched = decodeCatalogRow<StoredGrantDoc>(
              creditGrantsTable,
              existingByIdRows[0]
            )
            const [acctGrants, bal, starterUsed] = yield* Effect.all([
              ctx.readAccountGrants(cleanAccount),
              ctx.readAccountBalance(cleanAccount),
              ctx.countStarterGrants()
            ])
            const status = ctx.buildSummaryFromRows(
              cleanAccount,
              acctGrants,
              bal,
              starterUsed,
              nowMs
            )
            if (matched.accountId !== cleanAccount) {
              return {
                ok: false,
                alreadyGranted: false,
                grantId: cleanGrantId,
                amountMicros: matched.initialMicros,
                expiresAtMs: matched.expiresAtMs,
                code: "grant_id_conflict",
                message: `grantId ${cleanGrantId} is already assigned to another account.`,
                status
              }
            }
            return {
              ok: true,
              alreadyGranted: true,
              grantId: cleanGrantId,
              amountMicros: matched.initialMicros,
              expiresAtMs: matched.expiresAtMs,
              status
            }
          }

          if (cleanType === AGENT_GITHUB_GRANT_TYPE && cleanGhId.length > 0) {
            const ghRows = yield* db.query<Record<string, unknown>>(
              `SELECT * FROM ${grantsSql} WHERE ${q("github_user_id")} = ? AND ${q("grant_type")} = ? LIMIT 1`,
              [cleanGhId, AGENT_GITHUB_GRANT_TYPE]
            )
            if (ghRows[0]) {
              const matchedGh = decodeCatalogRow<StoredGrantDoc>(creditGrantsTable, ghRows[0])
              const [acctGrants, bal, starterUsed] = yield* Effect.all([
                ctx.readAccountGrants(cleanAccount),
                ctx.readAccountBalance(cleanAccount),
                ctx.countStarterGrants()
              ])
              const status = ctx.buildSummaryFromRows(
                cleanAccount,
                acctGrants,
                bal,
                starterUsed,
                nowMs
              )
              if (matchedGh.accountId === cleanAccount) {
                return {
                  ok: true,
                  alreadyGranted: true,
                  grantId: matchedGh.grantId,
                  amountMicros: matchedGh.initialMicros,
                  expiresAtMs: matchedGh.expiresAtMs,
                  status
                }
              }
              return {
                ok: false,
                alreadyGranted: false,
                grantId: matchedGh.grantId,
                amountMicros: 0,
                expiresAtMs: matchedGh.expiresAtMs,
                code: "github_already_claimed",
                message:
                  "This GitHub account has already claimed its $5.00 agent onboarding credit.",
                status
              }
            }
          }

          const [acctGrants, existingBalance, starterUsed] = yield* Effect.all([
            ctx.readAccountGrants(cleanAccount),
            ctx.readAccountBalance(cleanAccount),
            ctx.countStarterGrants()
          ])

          const insertedGrant: StoredGrantDoc = {
            _id: `cgrt:${cleanGrantId}`,
            _creationTime: nowMs,
            grantId: cleanGrantId,
            accountId: cleanAccount,
            ...(resolvedTeamId.length > 0 ? { teamId: resolvedTeamId } : {}),
            ...(input.allowedModels && input.allowedModels.length > 0
              ? { allowedModels: [...input.allowedModels] }
              : {}),
            grantType: cleanType,
            initialMicros: micros,
            remainingMicros: micros,
            grantedAtMs: nowMs,
            expiresAtMs: expiry,
            githubUserId: cleanGhId,
            githubLogin: cleanGhLogin,
            updatedMs: nowMs
          }

          if (input.bucket !== undefined) {
            grantBucketOverrides.set(cleanGrantId, input.bucket)
          }
          yield* ctx.writeGrantRow(insertedGrant._id, nowMs, insertedGrant, nowMs)
          const nextGrants = [...acctGrants, insertedGrant]
          const synced = yield* ctx.syncAccountBalanceInTx(
            cleanAccount,
            acctGrants,
            nextGrants,
            existingBalance,
            undefined,
            starterUsed,
            nowMs
          )

          yield* ctx.writeLedgerRow({
            entryId: `cr_${cleanGrantId}`,
            accountId: cleanAccount,
            teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
            actorAccountId: input.actorAccountId?.trim() || null,
            kind: "grant",
            deltaMicros: micros,
            amountMicros: micros,
            balanceAfterMicros: synced.summary.balanceUsdMicros,
            reason: cleanReason,
            grantId: cleanGrantId,
            createdAtMs: nowMs
          })

          yield* upsertRollupDeltasInTx(
            db,
            buildGrantRollupDeltas({
              accountId: cleanAccount,
              amountMicros: micros,
              createdAtMs: nowMs
            }),
            nowMs
          )

          yield* ctx.emitBalanceChangeAfterCommit({
            accountId: cleanAccount,
            prevBalanceMicros: synced.prevBalanceMicros,
            nextBalanceMicros: synced.summary.balanceUsdMicros,
            nowMs
          })

          return {
            ok: true,
            alreadyGranted: false,
            grantId: cleanGrantId,
            amountMicros: micros,
            expiresAtMs: expiry,
            status: synced.summary
          }
        }),
        { isolationLevel: "serializable", maxConflictRetries: 5 }
      )
    })

  const reservationMethods = makeCreditsReservationMethods(ctx, getAccountSummaryImpl)

  return {
    enforceBalance: ctx.enforceBalance,
    maxStarterClaims: ctx.maxStarterClaims,
    subscribeBalanceChanges: (listener) => {
      ctx.balanceListeners.add(listener)
      return () => {
        ctx.balanceListeners.delete(listener)
      }
    },

    seedInitialGrants: (grants) =>
      grants.length === 0
        ? Effect.void
        : db.transaction(
            Effect.gen(function* () {
              const touchedAccounts = new Set<string>()
              for (const seed of grants) {
                const nowMs = seed.updatedMs || seed.grantedAtMs || 1
                yield* ctx.writeGrantRow(`cgrt:${seed.grantId}`, seed.grantedAtMs, seed, nowMs)
                touchedAccounts.add(seed.accountId)
                const initMicros = Math.max(0, Math.trunc(seed.initialMicros))
                if (initMicros > 0) {
                  yield* ctx.writeLedgerRow({
                    entryId: `grant:${seed.grantId}`,
                    accountId: seed.accountId,
                    teamId: seed.teamId ?? null,
                    kind: "grant",
                    deltaMicros: initMicros,
                    amountMicros: initMicros,
                    balanceAfterMicros: Math.max(0, Math.trunc(seed.remainingMicros)),
                    reason: seed.grantType,
                    grantId: seed.grantId,
                    createdAtMs: seed.grantedAtMs
                  })
                  yield* upsertRollupDeltasInTx(
                    db,
                    buildGrantRollupDeltas({
                      accountId: seed.accountId,
                      amountMicros: initMicros,
                      createdAtMs: seed.grantedAtMs
                    }),
                    nowMs
                  )
                }
              }
              const starterUsed = yield* ctx.countStarterGrants()
              for (const acctId of touchedAccounts) {
                const acctGrants = yield* ctx.readAccountGrants(acctId)
                const existingBal = yield* ctx.readAccountBalance(acctId)
                const latestMs = acctGrants.reduce((acc, g) => Math.max(acc, g.updatedMs), 0)
                yield* ctx.syncAccountBalanceInTx(
                  acctId,
                  [],
                  acctGrants,
                  existingBal,
                  undefined,
                  starterUsed,
                  latestMs
                )
              }
            }),
            { isolationLevel: "serializable", maxConflictRetries: 5 }
          ),

    getAccountSummary: getAccountSummaryImpl,

    checkGitHubClaimed: (githubUserId) => {
      const cleanId = githubUserId.trim()
      if (!cleanId) {
        return Effect.succeed({ claimed: false, claimedByAccountId: null, githubLogin: null })
      }
      return db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${grantsSql} WHERE ${q("github_user_id")} = ? LIMIT 1`,
          [cleanId]
        )
        .pipe(
          Effect.map((rows) => {
            if (!rows[0]) {
              return { claimed: false, claimedByAccountId: null, githubLogin: null }
            }
            const g = decodeCatalogRow<StoredGrantDoc>(creditGrantsTable, rows[0])
            return {
              claimed: true,
              claimedByAccountId: g.accountId,
              githubLogin: g.githubLogin || null
            }
          })
        )
    },

    claimGitHubStarter: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* ctx.resolveNow(input.nowMs)
        const cleanAccount = input.accountId.trim()
        const cleanGhId = input.githubUserId.trim()
        const cleanGhLogin = input.githubLogin.trim()

        if (!cleanAccount || !cleanGhId) {
          const status = yield* getAccountSummaryImpl(cleanAccount, nowMs)
          return {
            ok: false,
            alreadyClaimedBySelf: false,
            code: "missing_github_identity",
            message: "Connect a verified GitHub account first.",
            status
          }
        }

        return yield* db.transaction(
          Effect.gen(function* () {
            const [acctGrants, existingBal, starterUsed, ghRows] = yield* Effect.all([
              ctx.readAccountGrants(cleanAccount),
              ctx.readAccountBalance(cleanAccount),
              ctx.countStarterGrants(),
              db.query<Record<string, unknown>>(
                `SELECT * FROM ${grantsSql} WHERE ${q("github_user_id")} = ?`,
                [cleanGhId]
              )
            ])

            const selfStarter = acctGrants.find((g) => isStarterGrantType(g.grantType))
            if (selfStarter) {
              return {
                ok: true,
                alreadyClaimedBySelf: true,
                status: ctx.buildSummaryFromRows(
                  cleanAccount,
                  acctGrants,
                  existingBal,
                  starterUsed,
                  nowMs
                )
              }
            }

            const existingGhStarter = ghRows
              .map((r) => decodeCatalogRow<StoredGrantDoc>(creditGrantsTable, r))
              .find((g) => isStarterGrantType(g.grantType))

            if (existingGhStarter) {
              const status = ctx.buildSummaryFromRows(
                cleanAccount,
                acctGrants,
                existingBal,
                starterUsed,
                nowMs
              )
              if (existingGhStarter.accountId === cleanAccount) {
                return { ok: true, alreadyClaimedBySelf: true, status }
              }
              return {
                ok: false,
                alreadyClaimedBySelf: false,
                code: "github_already_claimed",
                message: "This GitHub account has already claimed its starter credits.",
                status
              }
            }

            const ageEval = evaluateGitHubAccountAge(input.githubCreatedAtMs, nowMs)
            if (!ageEval.eligible) {
              return {
                ok: false,
                alreadyClaimedBySelf: false,
                code: "github_account_too_new",
                message: `Starter credits require a GitHub account at least ${ageEval.minAgeDays} days old (connected account is ${ageEval.ageDays} days old).`,
                status: ctx.buildSummaryFromRows(
                  cleanAccount,
                  acctGrants,
                  existingBal,
                  starterUsed,
                  nowMs
                )
              }
            }

            if (starterUsed >= ctx.maxStarterClaims) {
              return {
                ok: false,
                alreadyClaimedBySelf: false,
                code: "starter_credits_cap_reached",
                message: "All starter credit spots have been claimed.",
                status: ctx.buildSummaryFromRows(
                  cleanAccount,
                  acctGrants,
                  existingBal,
                  starterUsed,
                  nowMs
                )
              }
            }

            const grantId = starterGitHubGrantId(cleanGhId)
            const insertedGrant: StoredGrantDoc = {
              _id: `cgrt:${grantId}`,
              _creationTime: nowMs,
              grantId,
              accountId: cleanAccount,
              grantType: STARTER_GRANT_TYPE,
              initialMicros: STARTER_CREDIT_MICROS,
              remainingMicros: STARTER_CREDIT_MICROS,
              grantedAtMs: nowMs,
              expiresAtMs: nowMs + STARTER_CREDIT_EXPIRY_MS,
              githubUserId: cleanGhId,
              githubLogin: cleanGhLogin,
              updatedMs: nowMs
            }
            yield* ctx.writeGrantRow(insertedGrant._id, nowMs, insertedGrant, nowMs)

            const nextStarterUsed = starterUsed + 1
            const nextGrants = [...acctGrants, insertedGrant]
            const synced = yield* ctx.syncAccountBalanceInTx(
              cleanAccount,
              acctGrants,
              nextGrants,
              existingBal,
              undefined,
              nextStarterUsed,
              nowMs
            )

            yield* ctx.writeLedgerRow({
              entryId: `cr_${grantId}`,
              accountId: cleanAccount,
              kind: "grant",
              deltaMicros: STARTER_CREDIT_MICROS,
              amountMicros: STARTER_CREDIT_MICROS,
              balanceAfterMicros: synced.summary.balanceUsdMicros,
              reason: `GitHub starter credits ($10.00) for @${cleanGhLogin || cleanGhId}`,
              grantId,
              createdAtMs: nowMs
            })

            yield* upsertRollupDeltasInTx(
              db,
              buildGrantRollupDeltas({
                accountId: cleanAccount,
                amountMicros: STARTER_CREDIT_MICROS,
                createdAtMs: nowMs
              }),
              nowMs
            )

            yield* ctx.emitBalanceChangeAfterCommit({
              accountId: cleanAccount,
              prevBalanceMicros: synced.prevBalanceMicros,
              nextBalanceMicros: synced.summary.balanceUsdMicros,
              nowMs
            })

            return {
              ok: true,
              alreadyClaimedBySelf: false,
              status: synced.summary
            }
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    bumpStarterCreditsTo100: (input) =>
      Effect.gen(function* () {
        const dryRun = input?.dryRun === true
        const nowMs = yield* ctx.resolveNow(input?.nowMs)
        return yield* db.transaction(
          Effect.gen(function* () {
            const rows = yield* db.query<Record<string, unknown>>(
              `SELECT * FROM ${grantsSql} WHERE ${q("grant_type")} IN (?, ?, ?)`,
              [STARTER_GRANT_TYPE, LEGACY_STARTER_GRANT_TYPE, LEGACY_STARTER_100_GRANT_TYPE]
            )
            const starterGrants = rows.map((r) =>
              decodeCatalogRow<StoredGrantDoc>(creditGrantsTable, r)
            )
            const upgradedAccounts: Array<BumpStarterCreditsAccountResult> = []
            let alreadyAtTargetCount = 0
            let totalDeltaMicros = 0

            for (const grant of starterGrants) {
              if (grant.initialMicros >= STARTER_CREDIT_MICROS) {
                alreadyAtTargetCount += 1
                continue
              }
              const delta = STARTER_CREDIT_MICROS - grant.initialMicros
              const nextInitial = STARTER_CREDIT_MICROS
              const nextRemaining = grant.remainingMicros + delta
              totalDeltaMicros += delta
              upgradedAccounts.push({
                accountId: grant.accountId,
                githubLogin: grant.githubLogin,
                previousInitialMicros: grant.initialMicros,
                newInitialMicros: nextInitial,
                previousRemainingMicros: grant.remainingMicros,
                newRemainingMicros: nextRemaining,
                deltaMicros: delta
              })
              if (!dryRun) {
                const prevGrants = yield* ctx.readAccountGrants(grant.accountId)
                const updated: StoredGrantDoc = {
                  ...grant,
                  grantType: STARTER_GRANT_TYPE,
                  initialMicros: nextInitial,
                  remainingMicros: nextRemaining,
                  updatedMs: nowMs
                }
                yield* ctx.writeGrantRow(grant._id, grant._creationTime, updated, nowMs)
                const acctGrants = yield* ctx.readAccountGrants(grant.accountId)
                const existingBal = yield* ctx.readAccountBalance(grant.accountId)
                const synced = yield* ctx.syncAccountBalanceInTx(
                  grant.accountId,
                  prevGrants,
                  acctGrants,
                  existingBal,
                  undefined,
                  starterGrants.length,
                  nowMs
                )
                yield* ctx.writeLedgerRow({
                  entryId: `bump:${grant.grantId}:${nowMs}`,
                  accountId: grant.accountId,
                  kind: "grant",
                  deltaMicros: delta,
                  amountMicros: delta,
                  balanceAfterMicros: synced.summary.balanceUsdMicros,
                  reason: "Starter credits upgrade",
                  grantId: grant.grantId,
                  createdAtMs: nowMs
                })
                yield* upsertRollupDeltasInTx(
                  db,
                  buildGrantRollupDeltas({
                    accountId: grant.accountId,
                    amountMicros: delta,
                    createdAtMs: nowMs
                  }),
                  nowMs
                )
              }
            }

            return {
              dryRun,
              totalStarterGrants: starterGrants.length,
              upgradedCount: upgradedAccounts.length,
              alreadyAtTargetCount,
              totalDeltaMicros,
              upgradedAccounts
            }
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    grantCredits: grantCreditsImpl,

    grantTeamCredits: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* ctx.resolveNow(input.nowMs)
        const cleanTeamId = input.teamId.trim()
        const cleanGrantId = input.grantId.trim()
        const micros = Number.isFinite(input.amountMicros) ? Math.trunc(input.amountMicros) : 0
        const rawExpiry = Number.isFinite(input.expiresAtMs) ? Math.trunc(input.expiresAtMs) : 0
        const cleanType = (input.grantType ?? "").trim() || "team_grant"
        const expiry =
          rawExpiry <= 0 &&
          (input.bucket === "payg" || isNonExpiringGrant({ grantType: cleanType, expiresAtMs: rawExpiry }))
            ? PAYG_NEVER_EXPIRES_AT_MS
            : rawExpiry

        if (!cleanTeamId || !cleanGrantId || micros <= 0 || expiry <= nowMs) {
          const cleanAccount = cleanTeamId.length > 0 ? teamCreditAccountId(cleanTeamId) : ""
          const status = yield* getAccountSummaryImpl(cleanAccount, nowMs)
          return {
            ok: false,
            alreadyGranted: false,
            teamId: cleanTeamId,
            teamName: null,
            grantId: cleanGrantId,
            amountMicros: Math.max(0, micros),
            expiresAtMs: Math.max(0, expiry),
            code: "invalid_grant",
            message: "teamId, grantId, positive amountMicros, and future expiresAtMs are required.",
            status
          }
        }

        const teamRows = yield* db.query<Record<string, unknown>>(
          `SELECT ${q("name")} FROM ${teamsSql} WHERE ${q("team_id")} = ? LIMIT 1`,
          [cleanTeamId]
        )
        const teamName =
          teamRows[0] && typeof teamRows[0]["name"] === "string"
            ? teamRows[0]["name"]
            : null

        if (ctx.requireExistingTeam && !teamRows[0]) {
          const status = yield* getAccountSummaryImpl(teamCreditAccountId(cleanTeamId), nowMs)
          return {
            ok: false,
            alreadyGranted: false,
            teamId: cleanTeamId,
            teamName: null,
            grantId: cleanGrantId,
            amountMicros: 0,
            expiresAtMs: expiry,
            code: "team_not_found",
            message: `Team ${cleanTeamId} was not found.`,
            status
          }
        }

        const res = yield* grantCreditsImpl({
          accountId: teamCreditAccountId(cleanTeamId),
          teamId: cleanTeamId,
          grantId: cleanGrantId,
          amountMicros: micros,
          expiresAtMs: expiry,
          grantType: (input.grantType ?? "").trim() || "team_grant",
          reason: (input.reason ?? "").trim() || (input.grantType ?? "").trim() || "team_grant",
          actorAccountId: input.actorAccountId,
          nowMs
        })

        return {
          ...res,
          teamId: cleanTeamId,
          teamName
        }
      }),

    deduct: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* ctx.resolveNow(input.nowMs)
        const resolvedTeamId =
          (input.teamId ?? "").trim() || (parseTeamCreditAccountId(input.accountId) ?? "")
        const billingAccountId = resolveBillingAccountId(
          input.accountId,
          resolvedTeamId || undefined
        )
        const cleanIdem = (input.idempotencyKey ?? "").trim()
        const cleanTurnId = (input.turnId ?? "").trim() || cleanIdem
        const cleanActorId =
          input.actorAccountId?.trim() ||
          (resolvedTeamId.length > 0 && parseTeamCreditAccountId(input.accountId) === null
            ? input.accountId.trim()
            : null)
        const requested = Math.max(
          0,
          Math.trunc(Number.isFinite(input.amountMicros) ? input.amountMicros : 0)
        )
        const inTok = safeNonNegInt(input.inputTokens)
        const outTok = safeNonNegInt(input.outputTokens)
        const cacheTok = safeNonNegInt(input.cachedTokens)
        const reasonTok = safeNonNegInt(input.reasoningTokens)
        const hasTokens = inTok > 0 || outTok > 0 || reasonTok > 0

        return yield* db.transaction(
          Effect.gen(function* () {
            const candidateEntryId =
              cleanIdem.length > 0 ? `debit:${billingAccountId}:${cleanIdem}` : ""

            if (candidateEntryId.length > 0) {
              const idemRows = yield* db.query<Record<string, unknown>>(
                `SELECT ${q("id")} FROM ${ledgerSql} WHERE ${q("entry_id")} = ? LIMIT 1`,
                [candidateEntryId]
              )
              if (idemRows[0]) {
                const [grants, bal, starterUsed] = yield* Effect.all([
                  ctx.readAccountGrants(billingAccountId),
                  ctx.readAccountBalance(billingAccountId),
                  ctx.countStarterGrants()
                ])
                const summary = ctx.buildSummaryFromRows(
                  billingAccountId,
                  grants,
                  bal,
                  starterUsed,
                  nowMs
                )
                return {
                  ok: true,
                  deductedMicros: 0,
                  alreadyDeducted: true,
                  balanceUsdMicros: summary.balanceUsdMicros,
                  nearestExpiryMs: summary.nearestExpiryMs
                }
              }
            }

            if (cleanTurnId.length > 0) {
              const turnRows = yield* db.query<Record<string, unknown>>(
                `SELECT ${q("id")} FROM ${ledgerSql} WHERE ${q("account_id")} = ? AND ${q("turn_id")} = ? AND ${q("kind")} = 'debit' LIMIT 1`,
                [billingAccountId, cleanTurnId]
              )
              if (turnRows[0]) {
                const [grants, bal, starterUsed] = yield* Effect.all([
                  ctx.readAccountGrants(billingAccountId),
                  ctx.readAccountBalance(billingAccountId),
                  ctx.countStarterGrants()
                ])
                const summary = ctx.buildSummaryFromRows(
                  billingAccountId,
                  grants,
                  bal,
                  starterUsed,
                  nowMs
                )
                return {
                  ok: true,
                  deductedMicros: 0,
                  alreadyDeducted: true,
                  balanceUsdMicros: summary.balanceUsdMicros,
                  nearestExpiryMs: summary.nearestExpiryMs
                }
              }
            }

            const [grants, existingBal, starterUsed] = yield* Effect.all([
              ctx.readAccountGrants(billingAccountId),
              ctx.readAccountBalance(billingAccountId),
              ctx.countStarterGrants()
            ])

            const drained = yield* ctx.drainGrantsFifoInTx(
              grants,
              existingBal,
              requested,
              nowMs,
              input.model,
              {
                skipSubscriptionBucket: input.skipSubscriptionBucket,
                skipPaygBucket: input.skipPaygBucket,
                onlySubscriptionBucket: input.onlySubscriptionBucket,
                bucketOverrides: grantBucketOverrides
              }
            )
            const synced = yield* ctx.syncAccountBalanceInTx(
              billingAccountId,
              grants,
              drained.nextGrants,
              existingBal,
              drained.nextPaidMsat,
              starterUsed,
              nowMs
            )

            if (drained.deductedMicros > 0 || hasTokens) {
              localLedgerSeq += 1
              const entryId =
                candidateEntryId.length > 0
                  ? candidateEntryId
                  : cleanTurnId.length > 0
                    ? `debit:${billingAccountId}:${cleanTurnId}`
                    : `debit:${billingAccountId}:${input.reason}:${nowMs}:${localLedgerSeq}`

              yield* ctx.writeLedgerRow({
                entryId,
                accountId: billingAccountId,
                teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
                actorAccountId: cleanActorId,
                kind: "debit",
                deltaMicros: -drained.deductedMicros,
                amountMicros: drained.deductedMicros,
                balanceAfterMicros: synced.summary.balanceUsdMicros,
                reason: input.reason,
                model: input.model?.trim() || null,
                conversationId: input.conversationId?.trim() || null,
                turnId: cleanTurnId.length > 0 ? cleanTurnId : null,
                stopReason: input.stopReason?.trim() || null,
                inputTokens: inTok,
                outputTokens: outTok,
                cachedTokens: cacheTok,
                reasoningTokens: reasonTok,
                createdAtMs: nowMs
              })

              yield* upsertRollupDeltasInTx(
                db,
                buildDebitRollupDeltas({
                  accountId: billingAccountId,
                  model: input.model,
                  deductedMicros: drained.deductedMicros,
                  inputTokens: inTok,
                  outputTokens: outTok,
                  cachedTokens: cacheTok,
                  reasoningTokens: reasonTok,
                  createdAtMs: nowMs,
                  turnDelta: 1
                }),
                nowMs
              )
            }

            yield* ctx.emitBalanceChangeAfterCommit({
              accountId: billingAccountId,
              prevBalanceMicros: synced.prevBalanceMicros,
              nextBalanceMicros: synced.summary.balanceUsdMicros,
              nowMs
            })

            return {
              ok: true,
              deductedMicros: drained.deductedMicros,
              debitedByBucket: drained.debitedByBucket,
              alreadyDeducted: false,
              balanceUsdMicros: synced.summary.balanceUsdMicros,
              nearestExpiryMs: synced.summary.nearestExpiryMs
            }
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    ...reservationMethods,

    listGrants: (accountId) =>
      ctx.readAccountGrants(accountId.trim()).pipe(
        Effect.map((rows) =>
          rows.map(({ _id: _unusedId, _creationTime: _unusedCreated, ...rest }) => {
            const override = grantBucketOverrides.get(rest.grantId)
            return override !== undefined ? { ...rest, bucket: override } : rest
          })
        )
      ),

    listLedgerEntries: (accountId, listOpts) =>
      Effect.gen(function* () {
        const cleanAccount = accountId.trim()
        const pageSize =
          typeof listOpts?.limit === "number" &&
          Number.isFinite(listOpts.limit) &&
          listOpts.limit > 0
            ? Math.min(200, Math.max(1, Math.trunc(listOpts.limit)))
            : 50
        const beforeMs = listOpts?.beforeMs

        const [ledgerRows, grantRows] = yield* Effect.all([
          beforeMs !== undefined && Number.isFinite(beforeMs)
            ? db.query<Record<string, unknown>>(
                `SELECT * FROM ${ledgerSql} WHERE ${q("account_id")} = ? AND ${q("created_at_ms")} < ? ORDER BY ${q("created_at_ms")} DESC LIMIT ?`,
                [cleanAccount, Math.trunc(beforeMs), pageSize + 20]
              )
            : db.query<Record<string, unknown>>(
                `SELECT * FROM ${ledgerSql} WHERE ${q("account_id")} = ? ORDER BY ${q("created_at_ms")} DESC LIMIT ?`,
                [cleanAccount, pageSize + 20]
              ),
          ctx.readAccountGrants(cleanAccount)
        ])

        const decoded = ledgerRows
          .map((r) => decodeCatalogRow<StoredLedgerDoc>(creditLedgerTable, r))
          .filter(
            (r) =>
              !(
                r.stopReason === "settlement_exact" &&
                r.amountMicros === 0 &&
                (r.inputTokens ?? 0) === 0 &&
                (r.outputTokens ?? 0) === 0 &&
                (r.reasoningTokens ?? 0) === 0
              )
          )
          .map(toLedgerSnapshot)

        const recordedGrantIds = new Set<string>()
        for (const row of decoded) {
          if (row.grantId) recordedGrantIds.add(row.grantId)
        }

        const merged = [...decoded]
        for (const g of grantRows) {
          if (recordedGrantIds.has(g.grantId)) continue
          if (beforeMs !== undefined && g.grantedAtMs >= beforeMs) continue
          const existsRows = yield* db.query<Record<string, unknown>>(
            `SELECT ${q("id")} FROM ${ledgerSql} WHERE ${q("account_id")} = ? AND ${q("grant_id")} = ? LIMIT 1`,
            [cleanAccount, g.grantId]
          )
          if (existsRows[0]) continue
          merged.push({
            entryId: `legacy_grant:${g.grantId}`,
            accountId: g.accountId,
            teamId: g.teamId ?? null,
            actorAccountId: null,
            kind: "grant",
            deltaMicros: g.initialMicros,
            amountMicros: g.initialMicros,
            balanceAfterMicros: g.remainingMicros,
            reason: isStarterGrantType(g.grantType)
              ? `GitHub starter credits${g.githubLogin ? ` (@${g.githubLogin})` : ""}`
              : g.grantType,
            model: null,
            conversationId: null,
            turnId: null,
            grantId: g.grantId,
            stopReason: null,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            reasoningTokens: 0,
            createdAtMs: g.grantedAtMs
          })
        }

        merged.sort((a, b) => b.createdAtMs - a.createdAtMs)
        const hasMore = merged.length > pageSize
        const slice = hasMore ? merged.slice(0, pageSize) : merged
        const last = slice.at(-1)
        return {
          accountId: cleanAccount,
          entries: slice,
          hasMore,
          nextBeforeMs: hasMore && last ? last.createdAtMs : null
        }
      }),

    getUsageSummary: (accountId, explicitNowMs, timeZone) =>
      Effect.gen(function* () {
        const nowMs = yield* ctx.resolveNow(explicitNowMs)
        return yield* queryAccountUsageSummary(db, accountId.trim(), nowMs, timeZone)
      }),

    getNetworkUsageSummary: (explicitNowMs, timeZone) =>
      Effect.gen(function* () {
        const nowMs = yield* ctx.resolveNow(explicitNowMs)
        return yield* queryNetworkUsageSummary(db, nowMs, timeZone)
      }),

    getModelDailyNetworkSpend: (model, explicitNowMs) =>
      Effect.gen(function* () {
        const nowMs = yield* ctx.resolveNow(explicitNowMs)
        return yield* queryModelDailyNetworkSpend(db, model, nowMs)
      }),

    retireSubscriptionGrants: (accountId, explicitNowMs) =>
      Effect.gen(function* () {
        const cleanAccount = accountId.trim()
        const nowMs = yield* ctx.resolveNow(explicitNowMs)
        if (!cleanAccount) {
          return { retiredMicros: 0, retiredGrantCount: 0 }
        }
        return yield* db.transaction(
          Effect.gen(function* () {
            const [grants, existingBalance, starterUsed] = yield* Effect.all([
              ctx.readAccountGrants(cleanAccount),
              ctx.readAccountBalance(cleanAccount),
              ctx.countStarterGrants()
            ])
            let retiredMicros = 0
            let retiredGrantCount = 0
            const nextGrants: Array<StoredGrantDoc> = []
            for (const g of grants) {
              const bucket = classifyCreditGrantBucket(
                g.grantType,
                grantBucketOverrides.get(g.grantId) ?? g.bucket
              )
              if (bucket === "subscription" && g.remainingMicros > 0) {
                retiredMicros += Math.trunc(g.remainingMicros)
                retiredGrantCount += 1
                const zeroed: StoredGrantDoc = {
                  ...g,
                  remainingMicros: 0,
                  updatedMs: nowMs
                }
                yield* ctx.writeGrantRow(g._id, g._creationTime, zeroed, nowMs)
                nextGrants.push(zeroed)
              } else {
                nextGrants.push(g)
              }
            }
            if (retiredGrantCount > 0) {
              const synced = yield* ctx.syncAccountBalanceInTx(
                cleanAccount,
                grants,
                nextGrants,
                existingBalance,
                undefined,
                starterUsed,
                nowMs
              )
              yield* ctx.emitBalanceChangeAfterCommit({
                accountId: cleanAccount,
                prevBalanceMicros: synced.prevBalanceMicros,
                nextBalanceMicros: synced.summary.balanceUsdMicros,
                nowMs
              })
            }
            return { retiredMicros, retiredGrantCount }
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    sumActorMonthlyDebitMicros: (accountId, actorAccountId, sinceMs) =>
      Effect.gen(function* () {
        const cleanAccount = accountId.trim()
        const cleanActor = actorAccountId.trim()
        if (!cleanAccount || !cleanActor) return 0
        const rows = yield* db.query<{ readonly total: unknown }>(
          `SELECT COALESCE(SUM(${q("amount_micros")}), 0) AS total FROM ${ledgerSql} WHERE ${q("account_id")} = ? AND ${q("actor_account_id")} = ? AND ${q("kind")} = 'debit' AND ${q("created_at_ms")} >= ?`,
          [cleanAccount, cleanActor, Math.trunc(sinceMs)]
        )
        return Math.max(0, parseCountRow(rows[0]?.total))
      })
  }
}
