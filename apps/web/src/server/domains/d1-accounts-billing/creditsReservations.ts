/**
 * Domain D1 SERIALIZABLE Pre-Turn Credit Reservations, Post-Turn Settlements & Refunds.
 */
import {
  parseTeamCreditAccountId,
  resolveBillingAccountId
} from "@openagentsinc/shared/credits.ts"
import type { DbError } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import { creditLedgerTable } from "../../db/catalogDomainsPart1.ts"
import type { AccountCreditSummary } from "../../lib/creditLedgerTypes.ts"
import {
  computeEffectiveBalanceFromRows,
  type CreditsSqlContext,
  type D1CreditsRepository,
  DEFAULT_REFUND_EXPIRY_MS,
  isEligibleGrantForModel,
  safeNonNegInt,
  type StoredLedgerDoc
} from "./creditsSqlHelpers.ts"
import { decodeCatalogRow } from "./dbRuntime.ts"
import {
  buildDebitRollupDeltas,
  buildGrantRollupDeltas,
  upsertRollupDeltasInTx
} from "./rollupHelpers.ts"

export function makeCreditsReservationMethods(
  ctx: CreditsSqlContext,
  getAccountSummary: (
    accountId: string,
    nowMs?: number | undefined
  ) => Effect.Effect<AccountCreditSummary, DbError>
): Pick<D1CreditsRepository, "reserveCredits" | "settleReservation" | "refundCredits"> {
  const { db, q, ledgerSql } = ctx

  return {
    reserveCredits: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* ctx.resolveNow(input.nowMs)
        const resolvedTeamId =
          (input.teamId ?? "").trim() || (parseTeamCreditAccountId(input.accountId) ?? "")
        const billingAccountId = resolveBillingAccountId(
          input.accountId,
          resolvedTeamId || undefined
        )
        const cleanResId = input.reservationId.trim()
        const requested = Math.max(0, Math.trunc(input.amountMicros))

        if (!billingAccountId || !cleanResId || requested <= 0) {
          const status = yield* getAccountSummary(billingAccountId, nowMs)
          return {
            ok: false,
            alreadyReserved: false,
            reservationId: cleanResId,
            reservedMicros: 0,
            balanceUsdMicros: status.balanceUsdMicros,
            nearestExpiryMs: status.nearestExpiryMs,
            code: "invalid_reservation",
            message: "accountId, reservationId, and positive amountMicros are required."
          }
        }

        const entryId = `reserve:${billingAccountId}:${cleanResId}`
        return yield* db.transaction(
          Effect.gen(function* () {
            const [existingRows, grants, existingBal, starterUsed] = yield* Effect.all([
              db.query<Record<string, unknown>>(
                `SELECT * FROM ${ledgerSql} WHERE ${q("entry_id")} = ? LIMIT 1`,
                [entryId]
              ),
              ctx.readAccountGrants(billingAccountId),
              ctx.readAccountBalance(billingAccountId),
              ctx.countStarterGrants()
            ])

            if (existingRows[0]) {
              const doc = decodeCatalogRow<StoredLedgerDoc>(creditLedgerTable, existingRows[0])
              const summary = ctx.buildSummaryFromRows(
                billingAccountId,
                grants,
                existingBal,
                starterUsed,
                nowMs
              )
              return {
                ok: true,
                alreadyReserved: true,
                reservationId: cleanResId,
                reservedMicros: doc.amountMicros,
                balanceUsdMicros: summary.balanceUsdMicros,
                nearestExpiryMs: summary.nearestExpiryMs
              }
            }

            const eligibleGrants = grants.filter((g) => isEligibleGrantForModel(g, input.model))
            const available = computeEffectiveBalanceFromRows(existingBal, eligibleGrants, nowMs)
            if (available.totalUsdMicros < requested) {
              return {
                ok: false,
                alreadyReserved: false,
                reservationId: cleanResId,
                reservedMicros: 0,
                balanceUsdMicros: available.totalUsdMicros,
                nearestExpiryMs: available.nearestExpiryMs,
                code: "insufficient_credits",
                message: `Insufficient credit balance (${available.totalUsdMicros} < ${requested}).`
              }
            }

            const drained = yield* ctx.drainGrantsFifoInTx(
              grants,
              existingBal,
              requested,
              nowMs,
              input.model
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

            yield* ctx.writeLedgerRow({
              entryId,
              accountId: billingAccountId,
              teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
              actorAccountId: input.actorAccountId?.trim() || null,
              kind: "debit",
              deltaMicros: -drained.deductedMicros,
              amountMicros: drained.deductedMicros,
              balanceAfterMicros: synced.summary.balanceUsdMicros,
              reason: input.reason,
              model: input.model?.trim() || null,
              conversationId: input.conversationId?.trim() || null,
              turnId: `resv:${cleanResId}`,
              stopReason: "reserved",
              createdAtMs: nowMs
            })

            yield* upsertRollupDeltasInTx(
              db,
              buildDebitRollupDeltas({
                accountId: billingAccountId,
                model: input.model,
                deductedMicros: drained.deductedMicros,
                inputTokens: 0,
                outputTokens: 0,
                cachedTokens: 0,
                reasoningTokens: 0,
                createdAtMs: nowMs,
                turnDelta: 0
              }),
              nowMs
            )

            yield* ctx.emitBalanceChangeAfterCommit({
              accountId: billingAccountId,
              prevBalanceMicros: synced.prevBalanceMicros,
              nextBalanceMicros: synced.summary.balanceUsdMicros,
              nowMs
            })

            return {
              ok: true,
              alreadyReserved: false,
              reservationId: cleanResId,
              reservedMicros: drained.deductedMicros,
              balanceUsdMicros: synced.summary.balanceUsdMicros,
              nearestExpiryMs: synced.summary.nearestExpiryMs
            }
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    settleReservation: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* ctx.resolveNow(input.nowMs)
        const resolvedTeamId =
          (input.teamId ?? "").trim() || (parseTeamCreditAccountId(input.accountId) ?? "")
        const billingAccountId = resolveBillingAccountId(
          input.accountId,
          resolvedTeamId || undefined
        )
        const cleanResId = input.reservationId.trim()
        const actual = Math.max(0, Math.trunc(input.actualMicros))
        const inTok = safeNonNegInt(input.inputTokens)
        const outTok = safeNonNegInt(input.outputTokens)
        const cacheTok = safeNonNegInt(input.cachedTokens)
        const reasonTok = safeNonNegInt(input.reasoningTokens)

        const reserveEntryId = `reserve:${billingAccountId}:${cleanResId}`
        const settleEntryId = `settle:${billingAccountId}:${cleanResId}`

        return yield* db.transaction(
          Effect.gen(function* () {
            const [reserveRows, settleRows, grants, existingBal, starterUsed] =
              yield* Effect.all([
                db.query<Record<string, unknown>>(
                  `SELECT * FROM ${ledgerSql} WHERE ${q("entry_id")} = ? LIMIT 1`,
                  [reserveEntryId]
                ),
                db.query<Record<string, unknown>>(
                  `SELECT * FROM ${ledgerSql} WHERE ${q("entry_id")} = ? LIMIT 1`,
                  [settleEntryId]
                ),
                ctx.readAccountGrants(billingAccountId),
                ctx.readAccountBalance(billingAccountId),
                ctx.countStarterGrants()
              ])

            if (!reserveRows[0]) {
              const summary = ctx.buildSummaryFromRows(
                billingAccountId,
                grants,
                existingBal,
                starterUsed,
                nowMs
              )
              return {
                ok: false,
                alreadySettled: false,
                reservationId: cleanResId,
                reservedMicros: 0,
                settledMicros: 0,
                refundedMicros: 0,
                extraDeductedMicros: 0,
                balanceUsdMicros: summary.balanceUsdMicros,
                nearestExpiryMs: summary.nearestExpiryMs,
                code: "reservation_not_found",
                message: `Reservation ${cleanResId} was not found.`
              }
            }

            const reserveDoc = decodeCatalogRow<StoredLedgerDoc>(
              creditLedgerTable,
              reserveRows[0]
            )
            const reservedMicros = reserveDoc.amountMicros

            if (settleRows[0]) {
              const settleDoc = decodeCatalogRow<StoredLedgerDoc>(
                creditLedgerTable,
                settleRows[0]
              )
              const summary = ctx.buildSummaryFromRows(
                billingAccountId,
                grants,
                existingBal,
                starterUsed,
                nowMs
              )
              const refunded = settleDoc.deltaMicros > 0 ? settleDoc.deltaMicros : 0
              const extra = settleDoc.deltaMicros < 0 ? -settleDoc.deltaMicros : 0
              return {
                ok: true,
                alreadySettled: true,
                reservationId: cleanResId,
                reservedMicros,
                settledMicros: reservedMicros - refunded + extra,
                refundedMicros: refunded,
                extraDeductedMicros: extra,
                balanceUsdMicros: summary.balanceUsdMicros,
                nearestExpiryMs: summary.nearestExpiryMs
              }
            }

            const effectiveModel = input.model?.trim() || reserveDoc.model || undefined

            if (actual < reservedMicros) {
              const unused = reservedMicros - actual
              const restoredGrants = yield* ctx.restoreRefundToGrantsInTx(
                billingAccountId,
                resolvedTeamId || undefined,
                grants,
                `settle_${cleanResId}`,
                unused,
                undefined,
                nowMs + DEFAULT_REFUND_EXPIRY_MS,
                nowMs
              )
              const synced = yield* ctx.syncAccountBalanceInTx(
                billingAccountId,
                grants,
                restoredGrants,
                existingBal,
                undefined,
                starterUsed,
                nowMs
              )
              yield* ctx.writeLedgerRow({
                entryId: settleEntryId,
                accountId: billingAccountId,
                teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
                actorAccountId: input.actorAccountId?.trim() || null,
                kind: "grant",
                deltaMicros: unused,
                amountMicros: unused,
                balanceAfterMicros: synced.summary.balanceUsdMicros,
                reason: input.reason ?? "reservation_settlement_refund",
                model: effectiveModel ?? null,
                conversationId: input.conversationId?.trim() || reserveDoc.conversationId || null,
                turnId: input.turnId?.trim() || `settle:${cleanResId}`,
                stopReason: input.stopReason ?? "settled",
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
                  model: effectiveModel,
                  deductedMicros: -unused,
                  inputTokens: inTok,
                  outputTokens: outTok,
                  cachedTokens: cacheTok,
                  reasoningTokens: reasonTok,
                  createdAtMs: nowMs,
                  turnDelta: 1
                }),
                nowMs
              )
              yield* ctx.emitBalanceChangeAfterCommit({
                accountId: billingAccountId,
                prevBalanceMicros: synced.prevBalanceMicros,
                nextBalanceMicros: synced.summary.balanceUsdMicros,
                nowMs
              })
              return {
                ok: true,
                alreadySettled: false,
                reservationId: cleanResId,
                reservedMicros,
                settledMicros: actual,
                refundedMicros: unused,
                extraDeductedMicros: 0,
                balanceUsdMicros: synced.summary.balanceUsdMicros,
                nearestExpiryMs: synced.summary.nearestExpiryMs
              }
            }

            if (actual > reservedMicros) {
              const extraRequested = actual - reservedMicros
              const drained = yield* ctx.drainGrantsFifoInTx(
                grants,
                existingBal,
                extraRequested,
                nowMs,
                effectiveModel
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
              yield* ctx.writeLedgerRow({
                entryId: settleEntryId,
                accountId: billingAccountId,
                teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
                actorAccountId: input.actorAccountId?.trim() || null,
                kind: "debit",
                deltaMicros: -drained.deductedMicros,
                amountMicros: drained.deductedMicros,
                balanceAfterMicros: synced.summary.balanceUsdMicros,
                reason: input.reason ?? "reservation_settlement_overage",
                model: effectiveModel ?? null,
                conversationId: input.conversationId?.trim() || reserveDoc.conversationId || null,
                turnId: input.turnId?.trim() || `settle:${cleanResId}`,
                stopReason: input.stopReason ?? "settled",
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
                  model: effectiveModel,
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
              yield* ctx.emitBalanceChangeAfterCommit({
                accountId: billingAccountId,
                prevBalanceMicros: synced.prevBalanceMicros,
                nextBalanceMicros: synced.summary.balanceUsdMicros,
                nowMs
              })
              return {
                ok: true,
                alreadySettled: false,
                reservationId: cleanResId,
                reservedMicros,
                settledMicros: reservedMicros + drained.deductedMicros,
                refundedMicros: 0,
                extraDeductedMicros: drained.deductedMicros,
                balanceUsdMicros: synced.summary.balanceUsdMicros,
                nearestExpiryMs: synced.summary.nearestExpiryMs
              }
            }

            const summary = ctx.buildSummaryFromRows(
              billingAccountId,
              grants,
              existingBal,
              starterUsed,
              nowMs
            )
            yield* ctx.writeLedgerRow({
              entryId: settleEntryId,
              accountId: billingAccountId,
              teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
              actorAccountId: input.actorAccountId?.trim() || null,
              kind: "debit",
              deltaMicros: 0,
              amountMicros: 0,
              balanceAfterMicros: summary.balanceUsdMicros,
              reason: input.reason ?? "reservation_settlement_exact",
              model: effectiveModel ?? null,
              conversationId: input.conversationId?.trim() || reserveDoc.conversationId || null,
              turnId: input.turnId?.trim() || `settle:${cleanResId}`,
              stopReason: "settlement_exact",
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
                model: effectiveModel,
                deductedMicros: 0,
                inputTokens: inTok,
                outputTokens: outTok,
                cachedTokens: cacheTok,
                reasoningTokens: reasonTok,
                createdAtMs: nowMs,
                turnDelta: 1
              }),
              nowMs
            )
            return {
              ok: true,
              alreadySettled: false,
              reservationId: cleanResId,
              reservedMicros,
              settledMicros: reservedMicros,
              refundedMicros: 0,
              extraDeductedMicros: 0,
              balanceUsdMicros: summary.balanceUsdMicros,
              nearestExpiryMs: summary.nearestExpiryMs
            }
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      }),

    refundCredits: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* ctx.resolveNow(input.nowMs)
        const resolvedTeamId =
          (input.teamId ?? "").trim() || (parseTeamCreditAccountId(input.accountId) ?? "")
        const billingAccountId = resolveBillingAccountId(
          input.accountId,
          resolvedTeamId || undefined
        )
        const cleanRefundId = input.refundId.trim()
        const micros = Math.max(0, Math.trunc(input.amountMicros))

        if (!billingAccountId || !cleanRefundId || micros <= 0) {
          const status = yield* getAccountSummary(billingAccountId, nowMs)
          return {
            ok: false,
            alreadyRefunded: false,
            refundId: cleanRefundId,
            refundedMicros: 0,
            balanceUsdMicros: status.balanceUsdMicros,
            nearestExpiryMs: status.nearestExpiryMs,
            code: "invalid_refund",
            message: "accountId, refundId, and positive amountMicros are required."
          }
        }

        const entryId = `refund:${billingAccountId}:${cleanRefundId}`
        return yield* db.transaction(
          Effect.gen(function* () {
            const [existingRows, grants, existingBal, starterUsed] = yield* Effect.all([
              db.query<Record<string, unknown>>(
                `SELECT * FROM ${ledgerSql} WHERE ${q("entry_id")} = ? LIMIT 1`,
                [entryId]
              ),
              ctx.readAccountGrants(billingAccountId),
              ctx.readAccountBalance(billingAccountId),
              ctx.countStarterGrants()
            ])

            if (existingRows[0]) {
              const doc = decodeCatalogRow<StoredLedgerDoc>(creditLedgerTable, existingRows[0])
              const summary = ctx.buildSummaryFromRows(
                billingAccountId,
                grants,
                existingBal,
                starterUsed,
                nowMs
              )
              return {
                ok: true,
                alreadyRefunded: true,
                refundId: cleanRefundId,
                refundedMicros: doc.amountMicros,
                balanceUsdMicros: summary.balanceUsdMicros,
                nearestExpiryMs: summary.nearestExpiryMs
              }
            }

            const restoredGrants = yield* ctx.restoreRefundToGrantsInTx(
              billingAccountId,
              resolvedTeamId || undefined,
              grants,
              cleanRefundId,
              micros,
              input.grantId,
              input.expiresAtMs ?? nowMs + DEFAULT_REFUND_EXPIRY_MS,
              nowMs
            )
            const synced = yield* ctx.syncAccountBalanceInTx(
              billingAccountId,
              grants,
              restoredGrants,
              existingBal,
              undefined,
              starterUsed,
              nowMs
            )

            yield* ctx.writeLedgerRow({
              entryId,
              accountId: billingAccountId,
              teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
              actorAccountId: input.actorAccountId?.trim() || null,
              kind: "grant",
              deltaMicros: micros,
              amountMicros: micros,
              balanceAfterMicros: synced.summary.balanceUsdMicros,
              reason: input.reason,
              grantId: input.grantId ?? `rfnd:${cleanRefundId}`,
              createdAtMs: nowMs
            })

            yield* upsertRollupDeltasInTx(
              db,
              buildGrantRollupDeltas({
                accountId: billingAccountId,
                amountMicros: micros,
                createdAtMs: nowMs
              }),
              nowMs
            )

            yield* ctx.emitBalanceChangeAfterCommit({
              accountId: billingAccountId,
              prevBalanceMicros: synced.prevBalanceMicros,
              nextBalanceMicros: synced.summary.balanceUsdMicros,
              nowMs
            })

            return {
              ok: true,
              alreadyRefunded: false,
              refundId: cleanRefundId,
              refundedMicros: micros,
              balanceUsdMicros: synced.summary.balanceUsdMicros,
              nearestExpiryMs: synced.summary.nearestExpiryMs
            }
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
      })
  }
}
