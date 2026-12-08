// Firm reason: 6 (Focused server helper for verified NIP-XP Pylon XP awards pylon-serve / pylon-split-stage / pylon-check, buyer-funded USD payout isolation, and PA_VERDICT_STRIKE kind 3194 revocations #14555)
import { Effect } from "effect"
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  buildPylonXpAwardEvent,
  computePylonTierMultipliedXp,
  derivePylonCheckUniquenessKey,
  derivePylonServeUniquenessKey,
  derivePylonSplitStageUniquenessKey,
  isPylonSplitProductId,
  parseAndVerifyPylonReceiptEvent,
  parseAndVerifyPylonVerdictEvent,
  PYLON_XP_DEFAULT_BASE_CHECK,
  type PylonAtLevel,
  type PylonPooledProductId,
  type PylonXpRule
} from "@openagentsinc/shared/pylon-xp.ts"
import {
  buildSwarmRevocationEvent,
  formatUtcIsoWeekEpoch,
  SWARM_XP_KINDS,
  SWARM_XP_MAX_AWARD_XP,
  type SwarmXpStatusSnapshot
} from "@openagentsinc/shared/swarm-xp.ts"
import type { ConvexAdminClientApi } from "./ConvexAdminClient.ts"
import type { CreditLedgerServiceApi } from "./CreditLedgerService.ts"

export interface ConvexIdentityLinkDoc {
  readonly accountId: string
  readonly seederPubkey: string
  readonly githubUserId?: string | undefined
  readonly linkEventId: string
  readonly linkEventJson: string
  readonly linkedAtMs: number
}

export interface ConvexVerifiedAwardDoc {
  readonly awardEventId: string
  readonly refereePubkey: string
  readonly questId: string
  readonly questCoordinate: string
  readonly uniquenessKey: string
  readonly seederPubkey: string
  readonly accountId: string
  readonly btmh: string
  readonly epoch: string
  readonly xp: number
  readonly acceptedAtSec: number
  readonly awardEventJson: string
  readonly createdAtMs: number
  readonly revokedAtMs?: number | undefined
  readonly revocationEventId?: string | undefined
  readonly revocationReason?: string | undefined
  readonly xpClass?: "pirate" | "pylon" | "wizard" | "rogue" | "builder" | undefined
  readonly rule?: string | undefined
  readonly atLevel?: string | undefined
  readonly receiptId?: string | undefined
  readonly verdictId?: string | undefined
  readonly productId?: string | undefined
}

export interface ConvexRewardEpochDoc {
  readonly monthKey: string
  readonly budgetMicros: number
  readonly disbursedMicros: number
  readonly grantCount: number
  readonly status: "open" | "paused" | "closed"
  readonly updatedMs: number
}

export interface UpsertIdentityLinkConvexResult {
  readonly ok: boolean
  readonly code?: string | undefined
  readonly alreadyLinked: boolean
}

export interface RecordVerifiedAwardConvexResult {
  readonly ok: boolean
  readonly alreadyRecorded: boolean
}

export interface RevokeVerifiedAwardConvexResult {
  readonly ok: boolean
  readonly accountId?: string | undefined
}

export interface ReserveEpochBudgetConvexResult {
  readonly ok: boolean
  readonly code?: string | undefined
  readonly budgetMicros: number
  readonly disbursedMicros: number
  readonly remainingMicros: number
}

export interface PylonXpAwardInput {
  readonly accountId: string
  readonly rule: PylonXpRule
  readonly receiptEvent?: SignedNostrEvent | undefined
  readonly verdictEvent: SignedNostrEvent
  readonly corroboratorEvent?: SignedNostrEvent | undefined
  readonly nowMs?: number | undefined
}

export interface PylonXpAwardResult {
  readonly ok: boolean
  readonly alreadyRecorded: boolean
  readonly rule: PylonXpRule
  readonly atLevel: PylonAtLevel
  readonly xpAwarded: number
  readonly buyerPayoutMicros: number
  readonly awardEvent: SignedNostrEvent | null
  readonly status: SwarmXpStatusSnapshot
}

export interface PylonStrikeRevokeInput {
  readonly strikeVerdictEvent: SignedNostrEvent
  readonly awardEventId?: string | undefined
  readonly reason?: string | undefined
  readonly nowMs?: number | undefined
}

export interface PylonStrikeRevokeResult {
  readonly ok: boolean
  readonly revokedAwardIds: ReadonlyArray<string>
  readonly revocationEvents: ReadonlyArray<SignedNostrEvent>
  readonly clawedBackMicros: number
  readonly promoClaimsHalted: boolean
  readonly affectedAccountId: string | null
}

export interface StoredPylonAwardRecord {
  readonly awardEventId: string
  readonly uniquenessKey: string
  readonly accountId: string
  readonly awardeePubkey: string
  readonly rule: PylonXpRule
  readonly atLevel: PylonAtLevel
  readonly receiptId: string
  readonly verdictId: string
  readonly productId: PylonPooledProductId | null
  readonly epoch: string
  readonly xp: number
  readonly acceptedAtSec: number
  readonly awardEvent: SignedNostrEvent
}

export interface PylonXpHelperContext<E> {
  readonly refPriv: string
  readonly refereePubkey: string
  readonly checkerPubkey: string
  readonly nowFn: () => number
  readonly creditLedger: CreditLedgerServiceApi
  readonly convexAdmin: Pick<ConvexAdminClientApi, "query" | "mutation"> | undefined
  readonly linksByPubkey: Map<string, { readonly accountId: string }>
  readonly pylonAwardsById: Map<string, StoredPylonAwardRecord>
  readonly pylonAwardsByUniquenessKey: Map<string, StoredPylonAwardRecord>
  readonly revokedPylonAwardIds: Set<string>
  readonly revocations: Array<SignedNostrEvent>
  readonly promoHaltedAccounts: Set<string>
  readonly buyerFundedPayoutsByGrantId: Map<
    string,
    { readonly accountId: string; readonly amountMicros: number; readonly receiptId: string }
  >
  readonly grantsById: Map<
    string,
    {
      readonly accountId: string
      readonly amountMicros: number
      readonly awardEventId: string | null
      revoked: boolean
    }
  >
  readonly hydrateIdentityLinksFromConvex: (accountId: string) => Effect.Effect<void, E>
  readonly buildStatusSnapshot: (accountId: string, nowMs: number) => Effect.Effect<SwarmXpStatusSnapshot, E>
  readonly mapConvexErr: (op: string) => (err: unknown) => E
  readonly makeError: (message: string, status: number, code: string) => E
}

export function createPylonXpHandlers<E>(ctx: PylonXpHelperContext<E>): {
  readonly recordPylonAward: (input: PylonXpAwardInput) => Effect.Effect<PylonXpAwardResult, E>
  readonly revokePylonStrike: (input: PylonStrikeRevokeInput) => Effect.Effect<PylonStrikeRevokeResult, E>
} {
  const recordPylonAward = (input: PylonXpAwardInput): Effect.Effect<PylonXpAwardResult, E> =>
    Effect.gen(function*() {
      const nowMs = input.nowMs ?? ctx.nowFn()
      const nowSec = Math.floor(nowMs / 1000)
      const epoch = formatUtcIsoWeekEpoch(nowMs)

      const parsedVerdict = parseAndVerifyPylonVerdictEvent(input.verdictEvent)
      if (!parsedVerdict.ok) {
        const errCode =
          parsedVerdict.reason === "invalid_signature"
            ? "invalid_signature"
            : parsedVerdict.reason === "self_check_forbidden"
              ? "self_report_forbidden"
              : "invalid_input"
        return yield* Effect.fail(
          ctx.makeError(`Invalid Pylon verdict event (${parsedVerdict.reason}).`, 400, errCode)
        )
      }
      const verdictBody = parsedVerdict.body

      if (ctx.convexAdmin) {
        yield* ctx.hydrateIdentityLinksFromConvex(input.accountId)
      }

      if (input.rule === "pylon-check") {
        const checkerPubkey = input.verdictEvent.pubkey
        const link = ctx.linksByPubkey.get(checkerPubkey)
        if (!link || link.accountId !== input.accountId) {
          return yield* Effect.fail(
            ctx.makeError("Checker pubkey is not linked to this account via kind 13195.", 403, "not_linked")
          )
        }

        const evidence: Array<{ readonly id: string; readonly pubkey: string; readonly kind: number }> = [
          { id: input.verdictEvent.id, pubkey: input.verdictEvent.pubkey, kind: input.verdictEvent.kind }
        ]
        if (input.corroboratorEvent) {
          const parsedCorr = parseAndVerifyPylonVerdictEvent(input.corroboratorEvent)
          if (!parsedCorr.ok) {
            return yield* Effect.fail(
              ctx.makeError(
                `Invalid corroborator verdict event (${parsedCorr.reason}).`,
                400,
                parsedCorr.reason === "invalid_signature" ? "invalid_signature" : "invalid_input"
              )
            )
          }
          if (
            input.corroboratorEvent.pubkey === checkerPubkey ||
            input.corroboratorEvent.pubkey === verdictBody.provider_pubkey ||
            parsedCorr.body.receipt_id !== verdictBody.receipt_id ||
            parsedCorr.body.verdict !== verdictBody.verdict
          ) {
            return yield* Effect.fail(
              ctx.makeError(
                "Corroborator verdict must come from a distinct checker agreeing on receipt_id and verdict.",
                400,
                "uncorroborated_verdict"
              )
            )
          }
          evidence.push({
            id: input.corroboratorEvent.id,
            pubkey: input.corroboratorEvent.pubkey,
            kind: input.corroboratorEvent.kind
          })
        } else if (checkerPubkey !== ctx.checkerPubkey) {
          return yield* Effect.fail(
            ctx.makeError(
              "pylon-check requires a corroborated second distinct checker verdict (or trusted checker key).",
              400,
              "uncorroborated_verdict"
            )
          )
        }

        const ukey = derivePylonCheckUniquenessKey(verdictBody.verdict_id, checkerPubkey)
        const existingLocal = ctx.pylonAwardsByUniquenessKey.get(ukey)
        if (existingLocal) {
          const status = yield* ctx.buildStatusSnapshot(input.accountId, nowMs)
          return {
            ok: true,
            alreadyRecorded: true,
            rule: input.rule,
            atLevel: verdictBody.at_level,
            xpAwarded: 0,
            buyerPayoutMicros: 0,
            awardEvent: existingLocal.awardEvent,
            status
          }
        }

        const xp = Math.min(
          SWARM_XP_MAX_AWARD_XP,
          Math.max(1, Math.trunc(verdictBody.base_xp ?? PYLON_XP_DEFAULT_BASE_CHECK))
        )
        const awardEvent = buildPylonXpAwardEvent(
          ctx.refPriv,
          {
            v: 1,
            requires: [],
            type: "award",
            xp_class: "pylon",
            rule: "pylon-check",
            key: ukey,
            receipt_id: verdictBody.receipt_id,
            verdict_id: verdictBody.verdict_id,
            at_level: verdictBody.at_level,
            accepted_at: nowSec,
            evidence,
            awardees: [{ role: "checker", pubkey: checkerPubkey, xp }]
          },
          nowSec
        )

        if (ctx.convexAdmin) {
          const recRes = yield* ctx.convexAdmin
            .mutation<{ readonly ok: boolean; readonly alreadyRecorded: boolean }>(
              "swarmXp:recordVerifiedAwardInternal",
              {
                awardEventId: awardEvent.id,
                refereePubkey: ctx.refereePubkey,
                questId: "pylon-check",
                questCoordinate: `30193:${ctx.refereePubkey}:pylon-check@1`,
                uniquenessKey: ukey,
                seederPubkey: checkerPubkey,
                accountId: input.accountId,
                btmh: verdictBody.ir7_commit_sha256,
                epoch,
                xp,
                acceptedAtSec: nowSec,
                awardEventJson: JSON.stringify(awardEvent),
                xpClass: "pylon",
                rule: "pylon-check",
                atLevel: verdictBody.at_level,
                receiptId: verdictBody.receipt_id,
                verdictId: verdictBody.verdict_id,
                createdAtMs: nowMs
              }
            )
            .pipe(Effect.mapError(ctx.mapConvexErr("recordVerifiedAwardInternal")))
          if (recRes.alreadyRecorded) {
            const status = yield* ctx.buildStatusSnapshot(input.accountId, nowMs)
            return {
              ok: true,
              alreadyRecorded: true,
              rule: input.rule,
              atLevel: verdictBody.at_level,
              xpAwarded: 0,
              buyerPayoutMicros: 0,
              awardEvent: null,
              status
            }
          }
        }

        const stored: StoredPylonAwardRecord = {
          awardEventId: awardEvent.id,
          uniquenessKey: ukey,
          accountId: input.accountId,
          awardeePubkey: checkerPubkey,
          rule: "pylon-check",
          atLevel: verdictBody.at_level,
          receiptId: verdictBody.receipt_id,
          verdictId: verdictBody.verdict_id,
          productId: null,
          epoch,
          xp,
          acceptedAtSec: nowSec,
          awardEvent
        }
        ctx.pylonAwardsById.set(awardEvent.id, stored)
        ctx.pylonAwardsByUniquenessKey.set(ukey, stored)
        const status = yield* ctx.buildStatusSnapshot(input.accountId, nowMs)
        return {
          ok: true,
          alreadyRecorded: false,
          rule: "pylon-check",
          atLevel: verdictBody.at_level,
          xpAwarded: xp,
          buyerPayoutMicros: 0,
          awardEvent,
          status
        }
      }

      if (!input.receiptEvent) {
        return yield* Effect.fail(
          ctx.makeError(
            "Buyer-signed kind 3201 receiptEvent is required for Pylon serve/split-stage awards.",
            400,
            "invalid_input"
          )
        )
      }
      const parsedReceipt = parseAndVerifyPylonReceiptEvent(input.receiptEvent)
      if (!parsedReceipt.ok) {
        const errCode =
          parsedReceipt.reason === "invalid_signature"
            ? "invalid_signature"
            : parsedReceipt.reason === "self_report_forbidden"
              ? "self_report_forbidden"
              : "invalid_input"
        return yield* Effect.fail(
          ctx.makeError(`Invalid Pylon receipt event (${parsedReceipt.reason}).`, 400, errCode)
        )
      }
      const receiptBody = parsedReceipt.body

      if (verdictBody.verdict !== "PA_VERDICT_PASS") {
        return yield* Effect.fail(
          ctx.makeError("Cannot award Pylon XP for a PA_VERDICT_STRIKE verdict.", 400, "strike_verdict_rejected")
        )
      }
      if (
        verdictBody.receipt_id !== receiptBody.receipt_id ||
        verdictBody.provider_pubkey !== receiptBody.provider_pubkey ||
        verdictBody.at_level !== receiptBody.at_level
      ) {
        return yield* Effect.fail(
          ctx.makeError(
            "Verdict receipt_id, provider_pubkey, or at_level does not match buyer receipt.",
            400,
            "invalid_input"
          )
        )
      }
      if (input.rule === "pylon-split-stage") {
        if (receiptBody.stage_index < 1 || !isPylonSplitProductId(receiptBody.product_id)) {
          return yield* Effect.fail(
            ctx.makeError(
              "pylon-split-stage requires stage_index >= 1 and dense_split or sparse_expert product_id.",
              400,
              "invalid_input"
            )
          )
        }
      } else if (receiptBody.stage_index !== 0) {
        return yield* Effect.fail(
          ctx.makeError(
            "pylon-serve applies to stage_index 0; use pylon-split-stage for downstream stages.",
            400,
            "invalid_input"
          )
        )
      }

      const providerPubkey = receiptBody.provider_pubkey
      const link = ctx.linksByPubkey.get(providerPubkey)
      if (!link || link.accountId !== input.accountId) {
        return yield* Effect.fail(
          ctx.makeError("Provider pubkey is not linked to this account via kind 13195.", 403, "not_linked")
        )
      }

      const ukey =
        input.rule === "pylon-split-stage"
          ? derivePylonSplitStageUniquenessKey(receiptBody.receipt_id, receiptBody.stage_index, providerPubkey)
          : derivePylonServeUniquenessKey(receiptBody.receipt_id, providerPubkey)

      const existingLocal = ctx.pylonAwardsByUniquenessKey.get(ukey)
      if (existingLocal) {
        const status = yield* ctx.buildStatusSnapshot(input.accountId, nowMs)
        return {
          ok: true,
          alreadyRecorded: true,
          rule: input.rule,
          atLevel: receiptBody.at_level,
          xpAwarded: 0,
          buyerPayoutMicros: 0,
          awardEvent: existingLocal.awardEvent,
          status
        }
      }

      const xp = computePylonTierMultipliedXp(receiptBody.base_xp, receiptBody.at_level)
      const awardEvent = buildPylonXpAwardEvent(
        ctx.refPriv,
        {
          v: 1,
          requires: [],
          type: "award",
          xp_class: "pylon",
          rule: input.rule,
          key: ukey,
          receipt_id: receiptBody.receipt_id,
          verdict_id: verdictBody.verdict_id,
          at_level: receiptBody.at_level,
          product_id: receiptBody.product_id,
          accepted_at: nowSec,
          evidence: [
            { id: input.receiptEvent.id, pubkey: input.receiptEvent.pubkey, kind: input.receiptEvent.kind },
            { id: input.verdictEvent.id, pubkey: input.verdictEvent.pubkey, kind: input.verdictEvent.kind }
          ],
          awardees: [
            {
              role: input.rule === "pylon-split-stage" ? "split-stage" : "provider",
              pubkey: providerPubkey,
              xp
            }
          ]
        },
        nowSec
      )

      if (
        receiptBody.buyer_account_id &&
        receiptBody.buyer_spend_micros !== undefined &&
        receiptBody.buyer_spend_micros > 0
      ) {
        if (!ctx.creditLedger.grantCredits) {
          return yield* Effect.fail(
            ctx.makeError("CreditLedgerService unavailable for buyer-funded payout.", 503, "credits_unavailable")
          )
        }
        const buyerSummary = yield* ctx.creditLedger.getAccountSummary(receiptBody.buyer_account_id, nowMs)
        if (buyerSummary.balanceUsdMicros < receiptBody.buyer_spend_micros) {
          return yield* Effect.fail(
            ctx.makeError(
              "Buyer USD credit balance insufficient for metered Pylon settlement.",
              402,
              "insufficient_buyer_balance"
            )
          )
        }
      }

      if (ctx.convexAdmin) {
        const recRes = yield* ctx.convexAdmin
          .mutation<{ readonly ok: boolean; readonly alreadyRecorded: boolean }>(
            "swarmXp:recordVerifiedAwardInternal",
            {
              awardEventId: awardEvent.id,
              refereePubkey: ctx.refereePubkey,
              questId: input.rule,
              questCoordinate: `30193:${ctx.refereePubkey}:${input.rule}@1`,
              uniquenessKey: ukey,
              seederPubkey: providerPubkey,
              accountId: input.accountId,
              btmh: verdictBody.ir7_commit_sha256,
              epoch,
              xp,
              acceptedAtSec: nowSec,
              awardEventJson: JSON.stringify(awardEvent),
              xpClass: "pylon",
              rule: input.rule,
              atLevel: receiptBody.at_level,
              receiptId: receiptBody.receipt_id,
              verdictId: verdictBody.verdict_id,
              productId: receiptBody.product_id,
              createdAtMs: nowMs
            }
          )
          .pipe(Effect.mapError(ctx.mapConvexErr("recordVerifiedAwardInternal")))
        if (recRes.alreadyRecorded) {
          const status = yield* ctx.buildStatusSnapshot(input.accountId, nowMs)
          return {
            ok: true,
            alreadyRecorded: true,
            rule: input.rule,
            atLevel: receiptBody.at_level,
            xpAwarded: 0,
            buyerPayoutMicros: 0,
            awardEvent: null,
            status
          }
        }
      }

      let buyerPayoutMicros = 0
      if (
        receiptBody.buyer_account_id &&
        receiptBody.buyer_spend_micros !== undefined &&
        receiptBody.buyer_spend_micros > 0 &&
        ctx.creditLedger.grantCredits
      ) {
        const payoutGrantId = `pylon_buyer_payout:${receiptBody.receipt_id}:${receiptBody.stage_index}`
        if (!ctx.buyerFundedPayoutsByGrantId.has(payoutGrantId)) {
          const dedRes = yield* ctx.creditLedger.deduct({
            accountId: receiptBody.buyer_account_id,
            amountMicros: receiptBody.buyer_spend_micros,
            reason: `pylon_inference_spend:${receiptBody.receipt_id}:${receiptBody.stage_index}`,
            nowMs
          })
          if (dedRes.deductedMicros < receiptBody.buyer_spend_micros) {
            return yield* Effect.fail(
              ctx.makeError("Buyer USD credit deduction failed.", 402, "insufficient_buyer_balance")
            )
          }
          const grantRes = yield* ctx.creditLedger.grantCredits({
            accountId: input.accountId,
            grantId: payoutGrantId,
            amountMicros: receiptBody.buyer_spend_micros,
            expiresAtMs: nowMs + 3650 * 86_400_000,
            grantType: "pylon_buyer_payout",
            reason: `Metered Pylon Inference Settlement (${receiptBody.model})`,
            nowMs
          })
          if (grantRes.ok && !grantRes.alreadyGranted) {
            buyerPayoutMicros = receiptBody.buyer_spend_micros
            ctx.buyerFundedPayoutsByGrantId.set(payoutGrantId, {
              accountId: input.accountId,
              amountMicros: buyerPayoutMicros,
              receiptId: receiptBody.receipt_id
            })
          }
        }
      }

      const stored: StoredPylonAwardRecord = {
        awardEventId: awardEvent.id,
        uniquenessKey: ukey,
        accountId: input.accountId,
        awardeePubkey: providerPubkey,
        rule: input.rule,
        atLevel: receiptBody.at_level,
        receiptId: receiptBody.receipt_id,
        verdictId: verdictBody.verdict_id,
        productId: receiptBody.product_id,
        epoch,
        xp,
        acceptedAtSec: nowSec,
        awardEvent
      }
      ctx.pylonAwardsById.set(awardEvent.id, stored)
      ctx.pylonAwardsByUniquenessKey.set(ukey, stored)
      const status = yield* ctx.buildStatusSnapshot(input.accountId, nowMs)
      return {
        ok: true,
        alreadyRecorded: false,
        rule: input.rule,
        atLevel: receiptBody.at_level,
        xpAwarded: xp,
        buyerPayoutMicros,
        awardEvent,
        status
      }
    })

  const revokePylonStrike = (input: PylonStrikeRevokeInput): Effect.Effect<PylonStrikeRevokeResult, E> =>
    Effect.gen(function*() {
      const nowMs = input.nowMs ?? ctx.nowFn()
      const nowSec = Math.floor(nowMs / 1000)

      const parsedStrike = parseAndVerifyPylonVerdictEvent(input.strikeVerdictEvent)
      if (!parsedStrike.ok) {
        return yield* Effect.fail(
          ctx.makeError(
            `Invalid PA_VERDICT_STRIKE event (${parsedStrike.reason}).`,
            400,
            parsedStrike.reason === "invalid_signature" ? "invalid_signature" : "invalid_input"
          )
        )
      }
      const strikeBody = parsedStrike.body
      if (strikeBody.verdict !== "PA_VERDICT_STRIKE") {
        return yield* Effect.fail(
          ctx.makeError("Pylon strike revocation requires PA_VERDICT_STRIKE verdict.", 400, "invalid_input")
        )
      }

      const reason = `PA_VERDICT_STRIKE:${input.reason?.trim() || strikeBody.reason || strikeBody.verdict_id}`
      const targetAwardIds = new Set<string>()
      let affectedAccountId: string | null = ctx.linksByPubkey.get(strikeBody.provider_pubkey)?.accountId ?? null

      if (input.awardEventId) {
        targetAwardIds.add(input.awardEventId)
        const foundLocal = ctx.pylonAwardsById.get(input.awardEventId)
        if (foundLocal) affectedAccountId = foundLocal.accountId
      }
      for (const rec of ctx.pylonAwardsById.values()) {
        if (rec.receiptId === strikeBody.receipt_id && rec.awardeePubkey === strikeBody.provider_pubkey) {
          targetAwardIds.add(rec.awardEventId)
          affectedAccountId = rec.accountId
        }
      }

      const revocationEvents: Array<SignedNostrEvent> = []
      if (ctx.convexAdmin) {
        const batchRev = yield* ctx.convexAdmin
          .mutation<{
            readonly ok: boolean
            readonly revokedAwardIds: ReadonlyArray<string>
            readonly accountId?: string | undefined
          }>("swarmXp:revokeVerifiedAwardsByReceiptInternal", {
            receiptId: strikeBody.receipt_id,
            revocationEventId: input.strikeVerdictEvent.id,
            revocationReason: reason,
            revokedAtMs: nowMs
          })
          .pipe(Effect.mapError(ctx.mapConvexErr("revokeVerifiedAwardsByReceiptInternal")))
        for (const id of batchRev.revokedAwardIds) {
          targetAwardIds.add(id)
        }
        if (batchRev.accountId) affectedAccountId = batchRev.accountId
      }

      if (targetAwardIds.size === 0) {
        return yield* Effect.fail(
          ctx.makeError("No verified Pylon award found matching strike receipt or awardEventId.", 404, "award_not_found")
        )
      }

      let clawedBackMicros = 0
      for (const awardId of targetAwardIds) {
        const revEvent = buildSwarmRevocationEvent(
          ctx.refPriv,
          {
            v: 1,
            requires: [],
            type: "revocation",
            award: {
              id: awardId,
              pubkey: ctx.refereePubkey,
              kind: SWARM_XP_KINDS.award
            },
            reason
          },
          nowSec
        )
        revocationEvents.push(revEvent)
        ctx.revocations.push(revEvent)
        ctx.revokedPylonAwardIds.add(awardId)

        if (ctx.convexAdmin) {
          const revRes = yield* ctx.convexAdmin
            .mutation<{ readonly ok: boolean; readonly accountId?: string | undefined }>(
              "swarmXp:revokeVerifiedAwardInternal",
              {
                awardEventId: awardId,
                revocationEventId: revEvent.id,
                revocationReason: reason,
                revokedAtMs: nowMs
              }
            )
            .pipe(Effect.mapError(ctx.mapConvexErr("revokeVerifiedAwardInternal")))
          if (revRes.accountId) affectedAccountId = revRes.accountId
        }

        for (const g of ctx.grantsById.values()) {
          if (g.awardEventId === awardId && !g.revoked) {
            g.revoked = true
            const summary = yield* ctx.creditLedger.getAccountSummary(g.accountId, nowMs)
            const clawback = Math.min(g.amountMicros, summary.balanceUsdMicros)
            if (clawback > 0) {
              const ded = yield* ctx.creditLedger.deduct({
                accountId: g.accountId,
                amountMicros: clawback,
                reason: `pylon_strike_revoked:${awardId}`,
                nowMs
              })
              clawedBackMicros += ded.deductedMicros
            }
          }
        }
      }

      if (affectedAccountId) {
        ctx.promoHaltedAccounts.add(affectedAccountId)
      }

      return {
        ok: true,
        revokedAwardIds: Array.from(targetAwardIds),
        revocationEvents,
        clawedBackMicros,
        promoClaimsHalted: affectedAccountId !== null,
        affectedAccountId
      }
    })

  return { recordPylonAward, revokePylonStrike }
}
