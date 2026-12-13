// Firm reason: 6 (Focused server helper for verified NIP-XP Pylon XP awards pylon-serve / pylon-split-stage / pylon-check, HMAC blind canary adjudication, 7-day strike cooldowns, buyer-funded USD payout isolation, and PA_VERDICT_STRIKE kind 3194 revocations #14555 #14661)
import crypto from "node:crypto"
import { Effect } from "effect"
import type { OaciAtLevel } from "@openagentsinc/agent"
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
  PYLON_XP_DEFAULT_BASE_SERVE,
  PYLON_XP_DEFAULT_BASE_SPLIT_STAGE,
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
import type { NostrRelayPublisherApi } from "./lib/nostrRelayPublisher.ts"

export const PYLON_STRIKE_COOLDOWN_DAYS = 7 as const
export const PYLON_STRIKE_COOLDOWN_MS = PYLON_STRIKE_COOLDOWN_DAYS * 86_400_000
export const BLIND_CANARY_MIN_STRIKE_CHECKERS = 2 as const

const HEX_64_RE = /^[0-9a-f]{64}$/
const SAFE_EPOCH_ID_RE = /^[A-Za-z0-9._:/-]{3,96}$/

/** Maps OACI `AtLevel` (including `"tee"`) onto canonical `PylonAtLevel` for RFC-002 multipliers (`1.0x`..`3.0x`). */
export function normalizeOaciAtLevelToPylonAtLevel(level: OaciAtLevel | PylonAtLevel): PylonAtLevel {
  return level === "tee" ? "tee-gpu" : level
}

/** Canonicalizes a canary prompt before keyed HMAC-SHA256 digesting for deterministic retirement replay. */
export function canonicalizeCanaryPrompt(prompt: string): string {
  return prompt.replace(/\r\n/g, "\n").trim()
}

/** Computes the active-epoch `HMAC-SHA256(epochSecret, canonicalPrompt)` hex digest. */
export function computeBlindCanaryDigestHex(epochSecret: string, prompt: string): string {
  return crypto
    .createHmac("sha256", epochSecret)
    .update(canonicalizeCanaryPrompt(prompt), "utf8")
    .digest("hex")
}

/** Builds an active-epoch blind canary digest corpus (never leaks plaintext prompts or secret). */
export function createBlindCanaryCorpus(input: {
  readonly epochId: string
  readonly epochSecret: string
  readonly prompts: ReadonlyArray<string>
}): {
  readonly epochId: string
  readonly promptDigests: ReadonlyArray<string>
} {
  return {
    epochId: input.epochId,
    promptDigests: input.prompts.map((p) => computeBlindCanaryDigestHex(input.epochSecret, p))
  }
}

const constantTimeHex64Equal = (a: string, b: string): boolean => {
  if (a.length !== 64 || b.length !== 64) return false
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"))
}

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

export interface OaciBlindUsageEvidence {
  readonly requestId: string
  readonly pylonPubkey: string
  readonly atLevel: OaciAtLevel | PylonAtLevel
  readonly modelMerkleRoot: string
  readonly loraSha256?: string | null | undefined
  readonly promptTokens: number
  readonly completionTokens: number
  readonly finishReason: string
  readonly framesSha256: string
  readonly baseXp?: number | undefined
  readonly productId?: PylonPooledProductId | undefined
  readonly stageIndex?: number | undefined
}

export interface PylonXpAwardInput {
  readonly accountId: string
  readonly rule: PylonXpRule
  readonly receiptEvent?: SignedNostrEvent | undefined
  readonly oaciBlindUsage?: OaciBlindUsageEvidence | undefined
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
  readonly allowNoPriorAward?: boolean | undefined
  readonly revokeAllActiveForPubkey?: boolean | undefined
  readonly emitStrikeRevocationWhenEmpty?: boolean | undefined
  readonly nowMs?: number | undefined
}

export interface PylonStrikeRevokeResult {
  readonly ok: boolean
  readonly revokedAwardIds: ReadonlyArray<string>
  readonly revocationEvents: ReadonlyArray<SignedNostrEvent>
  readonly clawedBackMicros: number
  readonly promoClaimsHalted: boolean
  readonly affectedAccountId: string | null
  readonly activeStrikes: number
  readonly cooldownUntilMs: number
}

export interface PeerStrikeCooldownRecord {
  readonly providerPubkey: string
  readonly strikes: number
  readonly lastStrikeAtMs: number
  readonly cooldownUntilMs: number
  readonly lastReason: string
  readonly lastVerdictId: string
}

export interface StoredBlindCanaryEpoch {
  readonly epochId: string
  status: "active" | "retired"
  readonly createdAtMs: number
  retiredAtMs: number | null
  readonly promptDigests: ReadonlyArray<string>
  readonly promptDigestSet: ReadonlySet<string>
  epochSecret: string | null
  prompts: ReadonlyArray<string> | null
}

export type BlindCanaryEpochPublicView =
  | {
      readonly epochId: string
      readonly status: "active"
      readonly createdAtMs: number
      readonly promptDigests: ReadonlyArray<string>
    }
  | {
      readonly epochId: string
      readonly status: "retired"
      readonly createdAtMs: number
      readonly retiredAtMs: number
      readonly promptDigests: ReadonlyArray<string>
      readonly epochSecret: string
      readonly prompts: ReadonlyArray<string>
    }

export interface RegisterBlindCanaryEpochInput {
  readonly epochId: string
  readonly promptDigests: ReadonlyArray<string>
  readonly nowMs?: number | undefined
}

export interface RetireBlindCanaryEpochInput {
  readonly epochId: string
  readonly epochSecret: string
  readonly prompts: ReadonlyArray<string>
  readonly nowMs?: number | undefined
}

export interface AdjudicateBlindCanaryInput {
  readonly epochId: string
  readonly promptDigest: string
  readonly providerPubkey: string
  readonly receiptId: string
  readonly atLevel: PylonAtLevel
  readonly checkerVerdictEvents: ReadonlyArray<SignedNostrEvent>
  readonly reason?: string | undefined
  readonly nowMs?: number | undefined
}

export interface AdjudicateBlindCanaryResult {
  readonly ok: true
  readonly epochId: string
  readonly promptDigest: string
  readonly providerPubkey: string
  readonly outcome: "passed" | "pending_corroboration" | "contradicted"
  readonly verdict: "PA_VERDICT_PASS" | "PA_VERDICT_PENDING" | "PA_VERDICT_STRIKE"
  readonly distinctPassCheckers: ReadonlyArray<string>
  readonly distinctStrikeCheckers: ReadonlyArray<string>
  readonly strikeRecorded: boolean
  readonly activeStrikes: number
  readonly cooldownUntilMs: number | null
  readonly revokedAwardIds: ReadonlyArray<string>
  readonly revocationEvents: ReadonlyArray<SignedNostrEvent>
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
  readonly resolveNowMs: (explicitNowMs?: number) => Effect.Effect<number>
  readonly creditLedger: CreditLedgerServiceApi
  readonly convexAdmin: Pick<ConvexAdminClientApi, "query" | "mutation"> | undefined
  readonly nostrPublisher?: Pick<NostrRelayPublisherApi, "publishSignedEvent"> | undefined
  readonly linksByPubkey: Map<string, { readonly accountId: string }>
  readonly pylonAwardsById: Map<string, StoredPylonAwardRecord>
  readonly pylonAwardsByUniquenessKey: Map<string, StoredPylonAwardRecord>
  readonly revokedPylonAwardIds: Set<string>
  readonly revocations: Array<SignedNostrEvent>
  readonly promoHaltedAccounts: Set<string>
  readonly peerStrikeCooldowns: Map<string, PeerStrikeCooldownRecord>
  readonly blindCanaryEpochs: Map<string, StoredBlindCanaryEpoch>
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
  readonly getActivePeerStrikeCooldown: (
    providerPubkey: string,
    nowMs?: number
  ) => Effect.Effect<PeerStrikeCooldownRecord | null>
  readonly registerBlindCanaryEpoch: (
    input: RegisterBlindCanaryEpochInput
  ) => Effect.Effect<BlindCanaryEpochPublicView, E>
  readonly getBlindCanaryEpoch: (
    epochId: string
  ) => Effect.Effect<BlindCanaryEpochPublicView | null>
  readonly retireBlindCanaryEpoch: (
    input: RetireBlindCanaryEpochInput
  ) => Effect.Effect<BlindCanaryEpochPublicView, E>
  readonly adjudicateBlindCanary: (
    input: AdjudicateBlindCanaryInput
  ) => Effect.Effect<AdjudicateBlindCanaryResult, E>
  readonly resolveIdentityAccountByPubkey: (
    seederPubkey: string
  ) => Effect.Effect<string | null, E>
  readonly computePersistedPylonXpForPubkey: (
    providerPubkey: string
  ) => Effect.Effect<number, E>
} {
  const publishOutboundSafe = (event: SignedNostrEvent): Effect.Effect<void> =>
    ctx.nostrPublisher
      ? ctx.nostrPublisher.publishSignedEvent(event).pipe(Effect.ignore)
      : Effect.void

  const resolveIdentityAccountByPubkey = (
    seederPubkey: string
  ): Effect.Effect<string | null, E> =>
    Effect.gen(function*() {
      const clean = seederPubkey.trim().toLowerCase()
      const local = ctx.linksByPubkey.get(clean)
      if (local) return local.accountId
      if (!ctx.convexAdmin) return null
      const doc = yield* ctx.convexAdmin
        .query<{ readonly accountId: string; readonly seederPubkey: string } | null>(
          "swarmXp:getIdentityLinkByPubkeyInternal",
          { seederPubkey: clean }
        )
        .pipe(Effect.mapError(ctx.mapConvexErr("getIdentityLinkByPubkeyInternal")))
      if (!doc) return null
      ctx.linksByPubkey.set(clean, { accountId: doc.accountId })
      return doc.accountId
    })

  const computePersistedPylonXpForPubkey = (
    providerPubkey: string
  ): Effect.Effect<number, E> =>
    Effect.gen(function*() {
      const clean = providerPubkey.trim().toLowerCase()
      if (!ctx.convexAdmin) {
        let xp = 0
        for (const rec of ctx.pylonAwardsById.values()) {
          if (rec.awardeePubkey === clean && !ctx.revokedPylonAwardIds.has(rec.awardEventId)) {
            xp += rec.xp
          }
        }
        return xp
      }
      const rows = yield* ctx.convexAdmin
        .query<
          ReadonlyArray<{
            readonly awardEventId: string
            readonly xp: number
            readonly xpClass?: string | undefined
            readonly revokedAtMs?: number | undefined
          }>
        >("swarmXp:listVerifiedAwardsByPubkeyInternal", { seederPubkey: clean })
        .pipe(Effect.mapError(ctx.mapConvexErr("listVerifiedAwardsByPubkeyInternal")))
      let total = 0
      for (const row of rows) {
        if (
          row.revokedAtMs === undefined &&
          !ctx.revokedPylonAwardIds.has(row.awardEventId) &&
          (row.xpClass === undefined || row.xpClass === "pylon")
        ) {
          total += row.xp
        }
      }
      return total
    })

  const recordPeerStrike = (
    providerPubkey: string,
    nowMs: number,
    reason: string,
    verdictId: string
  ): Effect.Effect<PeerStrikeCooldownRecord, E> =>
    Effect.gen(function*() {
      const prev = ctx.peerStrikeCooldowns.get(providerPubkey)
      const activePrevStrikes = prev && prev.cooldownUntilMs > nowMs ? prev.strikes : 0
      const localNext: PeerStrikeCooldownRecord = {
        providerPubkey,
        strikes: activePrevStrikes + 1,
        lastStrikeAtMs: nowMs,
        cooldownUntilMs: nowMs + PYLON_STRIKE_COOLDOWN_MS,
        lastReason: reason,
        lastVerdictId: verdictId
      }
      if (!ctx.convexAdmin) {
        ctx.peerStrikeCooldowns.set(providerPubkey, localNext)
        return localNext
      }
      const saved = yield* ctx.convexAdmin
        .mutation<PeerStrikeCooldownRecord>("swarmXp:recordPeerStrikeInternal", {
          providerPubkey,
          nowMs,
          cooldownMs: PYLON_STRIKE_COOLDOWN_MS,
          reason,
          verdictId
        })
        .pipe(Effect.mapError(ctx.mapConvexErr("recordPeerStrikeInternal")))
      const next: PeerStrikeCooldownRecord = {
        providerPubkey: saved.providerPubkey,
        strikes: saved.strikes,
        lastStrikeAtMs: saved.lastStrikeAtMs,
        cooldownUntilMs: saved.cooldownUntilMs,
        lastReason: saved.lastReason,
        lastVerdictId: saved.lastVerdictId
      }
      ctx.peerStrikeCooldowns.set(providerPubkey, next)
      return next
    })

  const getActivePeerStrikeCooldown = (
    providerPubkey: string,
    nowMsInput?: number
  ): Effect.Effect<PeerStrikeCooldownRecord | null> =>
    Effect.gen(function*() {
      const nowMs = yield* ctx.resolveNowMs(nowMsInput)
      const clean = providerPubkey.trim().toLowerCase()
      if (ctx.convexAdmin) {
        const persisted = yield* ctx.convexAdmin
          .query<PeerStrikeCooldownRecord | null>("swarmXp:getPeerStrikeCooldownInternal", {
            providerPubkey: clean
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (persisted) {
          ctx.peerStrikeCooldowns.set(clean, persisted)
          return persisted.cooldownUntilMs > nowMs ? persisted : null
        }
      }
      const rec = ctx.peerStrikeCooldowns.get(clean)
      if (!rec || rec.cooldownUntilMs <= nowMs) return null
      return rec
    })

  const projectCanaryEpoch = (rec: StoredBlindCanaryEpoch): BlindCanaryEpochPublicView =>
    rec.status === "retired" && rec.retiredAtMs !== null && rec.epochSecret !== null && rec.prompts !== null
      ? {
          epochId: rec.epochId,
          status: "retired",
          createdAtMs: rec.createdAtMs,
          retiredAtMs: rec.retiredAtMs,
          promptDigests: rec.promptDigests,
          epochSecret: rec.epochSecret,
          prompts: rec.prompts
        }
      : {
          epochId: rec.epochId,
          status: "active",
          createdAtMs: rec.createdAtMs,
          promptDigests: rec.promptDigests
        }

  const recordPylonAward = (input: PylonXpAwardInput): Effect.Effect<PylonXpAwardResult, E> =>
    Effect.gen(function*() {
      const nowMs = yield* ctx.resolveNowMs(input.nowMs)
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
        yield* publishOutboundSafe(awardEvent)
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

      if (!input.receiptEvent && !input.oaciBlindUsage) {
        return yield* Effect.fail(
          ctx.makeError(
            "Buyer-signed kind 3201 receiptEvent or verified OACI blind_usage receipt is required for Pylon serve/split-stage awards.",
            400,
            "invalid_input"
          )
        )
      }

      if (verdictBody.verdict !== "PA_VERDICT_PASS") {
        return yield* Effect.fail(
          ctx.makeError("Cannot award Pylon XP for a PA_VERDICT_STRIKE verdict.", 400, "strike_verdict_rejected")
        )
      }

      let receiptId: string
      let providerPubkey: string
      let atLevel: PylonAtLevel
      let productId: PylonPooledProductId
      let stageIndex: number
      let baseXp: number
      let modelLabel: string
      let buyerAccountId: string | undefined
      let buyerSpendMicros: number | undefined
      const awardEvidence: Array<{ readonly id: string; readonly pubkey: string; readonly kind: number }> = []

      if (input.receiptEvent) {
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
        receiptId = receiptBody.receipt_id
        providerPubkey = receiptBody.provider_pubkey
        atLevel = receiptBody.at_level
        productId = receiptBody.product_id
        stageIndex = receiptBody.stage_index
        baseXp = receiptBody.base_xp
        modelLabel = receiptBody.model
        buyerAccountId = receiptBody.buyer_account_id
        buyerSpendMicros = receiptBody.buyer_spend_micros
        awardEvidence.push(
          { id: input.receiptEvent.id, pubkey: input.receiptEvent.pubkey, kind: input.receiptEvent.kind },
          { id: input.verdictEvent.id, pubkey: input.verdictEvent.pubkey, kind: input.verdictEvent.kind }
        )
      } else {
        const bu = input.oaciBlindUsage!
        const normalizedAtLevel = normalizeOaciAtLevelToPylonAtLevel(bu.atLevel)
        if (
          bu.requestId.trim().length < 4 ||
          !HEX_64_RE.test(bu.pylonPubkey) ||
          !HEX_64_RE.test(bu.modelMerkleRoot) ||
          !HEX_64_RE.test(bu.framesSha256) ||
          !Number.isInteger(bu.promptTokens) ||
          bu.promptTokens < 0 ||
          !Number.isInteger(bu.completionTokens) ||
          bu.completionTokens < 1
        ) {
          return yield* Effect.fail(
            ctx.makeError("Malformed OACI blind_usage receipt evidence.", 400, "invalid_input")
          )
        }
        receiptId = bu.requestId
        providerPubkey = bu.pylonPubkey
        atLevel = normalizedAtLevel
        productId =
          bu.productId ??
          (input.rule === "pylon-split-stage"
            ? "psionic.cluster.inference.pooled.dense_split"
            : "psionic.cluster.inference.pooled.remote_whole_request")
        stageIndex = bu.stageIndex ?? (input.rule === "pylon-split-stage" ? 1 : 0)
        const rawBase =
          bu.baseXp ??
          verdictBody.base_xp ??
          (input.rule === "pylon-split-stage" ? PYLON_XP_DEFAULT_BASE_SPLIT_STAGE : PYLON_XP_DEFAULT_BASE_SERVE)
        if (!Number.isInteger(rawBase) || rawBase < 1 || rawBase > SWARM_XP_MAX_AWARD_XP) {
          return yield* Effect.fail(ctx.makeError("Invalid OACI baseXp.", 400, "invalid_input"))
        }
        baseXp = rawBase
        modelLabel = `oaci:${bu.modelMerkleRoot.slice(0, 12)}`
        awardEvidence.push({
          id: input.verdictEvent.id,
          pubkey: input.verdictEvent.pubkey,
          kind: input.verdictEvent.kind
        })
        if (input.corroboratorEvent) {
          const parsedCorr = parseAndVerifyPylonVerdictEvent(input.corroboratorEvent)
          if (
            !parsedCorr.ok ||
            input.corroboratorEvent.pubkey === input.verdictEvent.pubkey ||
            input.corroboratorEvent.pubkey === providerPubkey ||
            parsedCorr.body.receipt_id !== receiptId ||
            parsedCorr.body.verdict !== "PA_VERDICT_PASS"
          ) {
            return yield* Effect.fail(
              ctx.makeError("Invalid corroborator verdict for OACI award.", 400, "uncorroborated_verdict")
            )
          }
          awardEvidence.push({
            id: input.corroboratorEvent.id,
            pubkey: input.corroboratorEvent.pubkey,
            kind: input.corroboratorEvent.kind
          })
        }
      }

      if (
        verdictBody.receipt_id !== receiptId ||
        verdictBody.provider_pubkey !== providerPubkey ||
        verdictBody.at_level !== atLevel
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
        if (stageIndex < 1 || !isPylonSplitProductId(productId)) {
          return yield* Effect.fail(
            ctx.makeError(
              "pylon-split-stage requires stage_index >= 1 and dense_split or sparse_expert product_id.",
              400,
              "invalid_input"
            )
          )
        }
      } else if (stageIndex !== 0) {
        return yield* Effect.fail(
          ctx.makeError(
            "pylon-serve applies to stage_index 0; use pylon-split-stage for downstream stages.",
            400,
            "invalid_input"
          )
        )
      }

      const link = ctx.linksByPubkey.get(providerPubkey)
      if (!link || link.accountId !== input.accountId) {
        return yield* Effect.fail(
          ctx.makeError("Provider pubkey is not linked to this account via kind 13195.", 403, "not_linked")
        )
      }

      const ukey =
        input.rule === "pylon-split-stage"
          ? derivePylonSplitStageUniquenessKey(receiptId, stageIndex, providerPubkey)
          : derivePylonServeUniquenessKey(receiptId, providerPubkey)

      const existingLocal = ctx.pylonAwardsByUniquenessKey.get(ukey)
      if (existingLocal) {
        const status = yield* ctx.buildStatusSnapshot(input.accountId, nowMs)
        return {
          ok: true,
          alreadyRecorded: true,
          rule: input.rule,
          atLevel,
          xpAwarded: 0,
          buyerPayoutMicros: 0,
          awardEvent: existingLocal.awardEvent,
          status
        }
      }

      const xp = computePylonTierMultipliedXp(baseXp, atLevel)
      const awardEvent = buildPylonXpAwardEvent(
        ctx.refPriv,
        {
          v: 1,
          requires: [],
          type: "award",
          xp_class: "pylon",
          rule: input.rule,
          key: ukey,
          receipt_id: receiptId,
          verdict_id: verdictBody.verdict_id,
          at_level: atLevel,
          product_id: productId,
          accepted_at: nowSec,
          evidence: awardEvidence,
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

      if (buyerAccountId && buyerSpendMicros !== undefined && buyerSpendMicros > 0) {
        if (!ctx.creditLedger.grantCredits) {
          return yield* Effect.fail(
            ctx.makeError("CreditLedgerService unavailable for buyer-funded payout.", 503, "credits_unavailable")
          )
        }
        const buyerSummary = yield* ctx.creditLedger.getAccountSummary(buyerAccountId, nowMs)
        if (buyerSummary.balanceUsdMicros < buyerSpendMicros) {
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
              atLevel,
              receiptId,
              verdictId: verdictBody.verdict_id,
              productId,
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
            atLevel,
            xpAwarded: 0,
            buyerPayoutMicros: 0,
            awardEvent: null,
            status
          }
        }
      }

      let buyerPayoutMicros = 0
      if (
        buyerAccountId &&
        buyerSpendMicros !== undefined &&
        buyerSpendMicros > 0 &&
        ctx.creditLedger.grantCredits
      ) {
        const payoutGrantId = `pylon_buyer_payout:${receiptId}:${stageIndex}`
        if (!ctx.buyerFundedPayoutsByGrantId.has(payoutGrantId)) {
          const dedRes = yield* ctx.creditLedger.deduct({
            accountId: buyerAccountId,
            amountMicros: buyerSpendMicros,
            reason: `pylon_inference_spend:${receiptId}:${stageIndex}`,
            nowMs
          })
          if (dedRes.deductedMicros < buyerSpendMicros) {
            return yield* Effect.fail(
              ctx.makeError("Buyer USD credit deduction failed.", 402, "insufficient_buyer_balance")
            )
          }
          const grantRes = yield* ctx.creditLedger.grantCredits({
            accountId: input.accountId,
            grantId: payoutGrantId,
            amountMicros: buyerSpendMicros,
            expiresAtMs: nowMs + 3650 * 86_400_000,
            grantType: "pylon_buyer_payout",
            reason: `Metered Pylon Inference Settlement (${modelLabel})`,
            nowMs
          })
          if (grantRes.ok && !grantRes.alreadyGranted) {
            buyerPayoutMicros = buyerSpendMicros
            ctx.buyerFundedPayoutsByGrantId.set(payoutGrantId, {
              accountId: input.accountId,
              amountMicros: buyerPayoutMicros,
              receiptId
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
        atLevel,
        receiptId,
        verdictId: verdictBody.verdict_id,
        productId,
        epoch,
        xp,
        acceptedAtSec: nowSec,
        awardEvent
      }
      ctx.pylonAwardsById.set(awardEvent.id, stored)
      ctx.pylonAwardsByUniquenessKey.set(ukey, stored)
      yield* publishOutboundSafe(awardEvent)
      const status = yield* ctx.buildStatusSnapshot(input.accountId, nowMs)
      return {
        ok: true,
        alreadyRecorded: false,
        rule: input.rule,
        atLevel,
        xpAwarded: xp,
        buyerPayoutMicros,
        awardEvent,
        status
      }
    })

  const revokePylonStrike = (input: PylonStrikeRevokeInput): Effect.Effect<PylonStrikeRevokeResult, E> =>
    Effect.gen(function*() {
      const nowMs = yield* ctx.resolveNowMs(input.nowMs)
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
      let affectedAccountId: string | null =
        ctx.linksByPubkey.get(strikeBody.provider_pubkey)?.accountId ??
        (yield* resolveIdentityAccountByPubkey(strikeBody.provider_pubkey))

      if (input.awardEventId) {
        targetAwardIds.add(input.awardEventId)
        const foundLocal = ctx.pylonAwardsById.get(input.awardEventId)
        if (foundLocal) affectedAccountId = foundLocal.accountId
      }
      for (const rec of ctx.pylonAwardsById.values()) {
        if (
          rec.awardeePubkey === strikeBody.provider_pubkey &&
          (rec.receiptId === strikeBody.receipt_id ||
            (input.revokeAllActiveForPubkey === true && !ctx.revokedPylonAwardIds.has(rec.awardEventId)))
        ) {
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

      if (targetAwardIds.size === 0 && !input.allowNoPriorAward) {
        return yield* Effect.fail(
          ctx.makeError("No verified Pylon award found matching strike receipt or awardEventId.", 404, "award_not_found")
        )
      }

      const cooldownRec = yield* recordPeerStrike(strikeBody.provider_pubkey, nowMs, reason, strikeBody.verdict_id)

      if (targetAwardIds.size === 0 && input.emitStrikeRevocationWhenEmpty === true) {
        const revEvent = buildSwarmRevocationEvent(
          ctx.refPriv,
          {
            v: 1,
            requires: [],
            type: "revocation",
            award: { id: input.strikeVerdictEvent.id, pubkey: ctx.refereePubkey, kind: SWARM_XP_KINDS.award },
            reason
          },
          nowSec
        )
        revocationEvents.push(revEvent)
        yield* publishOutboundSafe(revEvent)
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
        yield* publishOutboundSafe(revEvent)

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
        affectedAccountId,
        activeStrikes: cooldownRec.strikes,
        cooldownUntilMs: cooldownRec.cooldownUntilMs
      }
    })

  const registerBlindCanaryEpoch = (
    input: RegisterBlindCanaryEpochInput
  ): Effect.Effect<BlindCanaryEpochPublicView, E> =>
    Effect.gen(function*() {
      const nowMs = yield* ctx.resolveNowMs(input.nowMs)
      const epochId = input.epochId.trim()
      if (!SAFE_EPOCH_ID_RE.test(epochId)) {
        return yield* Effect.fail(ctx.makeError("Invalid blind canary epochId.", 400, "invalid_input"))
      }
      if (ctx.blindCanaryEpochs.has(epochId)) {
        return yield* Effect.fail(
          ctx.makeError(`Blind canary epoch "${epochId}" already registered.`, 409, "invalid_input")
        )
      }
      if (input.promptDigests.length === 0 || input.promptDigests.length > 4096) {
        return yield* Effect.fail(
          ctx.makeError("Blind canary epoch requires 1..4096 HMAC-SHA256 prompt digests.", 400, "invalid_input")
        )
      }
      const normDigests: Array<string> = []
      const seen = new Set<string>()
      for (const raw of input.promptDigests) {
        const d = raw.trim().toLowerCase()
        if (!HEX_64_RE.test(d) || seen.has(d)) {
          return yield* Effect.fail(
            ctx.makeError("Blind canary promptDigests must be unique 64-hex HMAC-SHA256 digests.", 400, "invalid_input")
          )
        }
        seen.add(d)
        normDigests.push(d)
      }
      const stored: StoredBlindCanaryEpoch = {
        epochId,
        status: "active",
        createdAtMs: nowMs,
        retiredAtMs: null,
        promptDigests: normDigests,
        promptDigestSet: seen,
        epochSecret: null,
        prompts: null
      }
      if (ctx.convexAdmin) {
        const regRes = yield* ctx.convexAdmin
          .mutation<{
            readonly ok: boolean
            readonly code?: string | undefined
            readonly epoch: {
              readonly epochId: string
              readonly status: "active" | "retired"
              readonly createdAtMs: number
              readonly retiredAtMs: number | null
              readonly promptDigests: ReadonlyArray<string>
              readonly epochSecret: string | null
              readonly prompts: ReadonlyArray<string> | null
            } | null
          }>("swarmXp:registerBlindCanaryEpochInternal", {
            epochId,
            promptDigests: normDigests,
            createdAtMs: nowMs
          })
          .pipe(Effect.mapError(ctx.mapConvexErr("registerBlindCanaryEpochInternal")))
        if (!regRes.ok) {
          return yield* Effect.fail(
            ctx.makeError(`Blind canary epoch "${epochId}" already registered.`, 409, "invalid_input")
          )
        }
      }
      ctx.blindCanaryEpochs.set(epochId, stored)
      return projectCanaryEpoch(stored)
    })

  const hydrateBlindCanaryEpoch = (
    epochId: string
  ): Effect.Effect<StoredBlindCanaryEpoch | null, E> =>
    Effect.gen(function*() {
      const clean = epochId.trim()
      if (ctx.convexAdmin) {
        const doc = yield* ctx.convexAdmin
          .query<{
            readonly epochId: string
            readonly status: "active" | "retired"
            readonly createdAtMs: number
            readonly retiredAtMs: number | null
            readonly promptDigests: ReadonlyArray<string>
            readonly epochSecret: string | null
            readonly prompts: ReadonlyArray<string> | null
          } | null>("swarmXp:getBlindCanaryEpochInternal", { epochId: clean })
          .pipe(Effect.mapError(ctx.mapConvexErr("getBlindCanaryEpochInternal")))
        if (doc !== null) {
          const hydrated: StoredBlindCanaryEpoch = {
            epochId: doc.epochId,
            status: doc.status,
            createdAtMs: doc.createdAtMs,
            retiredAtMs: doc.retiredAtMs,
            promptDigests: doc.promptDigests,
            promptDigestSet: new Set(doc.promptDigests),
            epochSecret: doc.epochSecret,
            prompts: doc.prompts
          }
          ctx.blindCanaryEpochs.set(clean, hydrated)
          return hydrated
        }
      }
      return ctx.blindCanaryEpochs.get(clean) ?? null
    })

  const getBlindCanaryEpoch = (epochId: string): Effect.Effect<BlindCanaryEpochPublicView | null> =>
    hydrateBlindCanaryEpoch(epochId).pipe(
      Effect.map((found) => (found ? projectCanaryEpoch(found) : null)),
      Effect.orElseSucceed(() => {
        const local = ctx.blindCanaryEpochs.get(epochId.trim())
        return local ? projectCanaryEpoch(local) : null
      })
    )

  const retireBlindCanaryEpoch = (
    input: RetireBlindCanaryEpochInput
  ): Effect.Effect<BlindCanaryEpochPublicView, E> =>
    Effect.gen(function*() {
      const nowMs = yield* ctx.resolveNowMs(input.nowMs)
      const epochId = input.epochId.trim()
      const stored = yield* hydrateBlindCanaryEpoch(epochId)
      if (!stored) {
        return yield* Effect.fail(ctx.makeError(`Blind canary epoch "${epochId}" not found.`, 404, "quest_not_found"))
      }
      if (stored.status === "retired") {
        return projectCanaryEpoch(stored)
      }
      if (input.epochSecret.length < 16) {
        return yield* Effect.fail(
          ctx.makeError("Blind canary epochSecret must be at least 16 characters.", 400, "invalid_input")
        )
      }
      if (input.prompts.length !== stored.promptDigests.length) {
        return yield* Effect.fail(
          ctx.makeError(
            "Revealed blind canary prompt count does not match registered digest count.",
            400,
            "proof_verification_failed"
          )
        )
      }
      const canonicalPrompts: Array<string> = []
      for (let i = 0; i < input.prompts.length; i++) {
        const canonical = canonicalizeCanaryPrompt(input.prompts[i]!)
        const expectedDigest = stored.promptDigests[i]!
        const gotDigest = computeBlindCanaryDigestHex(input.epochSecret, canonical)
        if (!constantTimeHex64Equal(gotDigest, expectedDigest)) {
          return yield* Effect.fail(
            ctx.makeError(
              `Revealed blind canary prompt[${i}] HMAC-SHA256 digest mismatch.`,
              400,
              "proof_verification_failed"
            )
          )
        }
        canonicalPrompts.push(canonical)
      }
      if (ctx.convexAdmin) {
        yield* ctx.convexAdmin
          .mutation("swarmXp:retireBlindCanaryEpochInternal", {
            epochId,
            retiredAtMs: nowMs,
            epochSecret: input.epochSecret,
            prompts: canonicalPrompts
          })
          .pipe(Effect.mapError(ctx.mapConvexErr("retireBlindCanaryEpochInternal")))
      }
      stored.status = "retired"
      stored.retiredAtMs = nowMs
      stored.epochSecret = input.epochSecret
      stored.prompts = canonicalPrompts
      return projectCanaryEpoch(stored)
    })

  const adjudicateBlindCanary = (
    input: AdjudicateBlindCanaryInput
  ): Effect.Effect<AdjudicateBlindCanaryResult, E> =>
    Effect.gen(function*() {
      const nowMs = yield* ctx.resolveNowMs(input.nowMs)
      const epochId = input.epochId.trim()
      const promptDigest = input.promptDigest.trim().toLowerCase()
      const stored = yield* hydrateBlindCanaryEpoch(epochId)
      if (!stored || stored.status !== "active") {
        return yield* Effect.fail(
          ctx.makeError(`Active blind canary epoch "${epochId}" not found.`, 404, "quest_not_found")
        )
      }
      if (!HEX_64_RE.test(promptDigest) || !stored.promptDigestSet.has(promptDigest)) {
        return yield* Effect.fail(
          ctx.makeError("Unknown blind canary promptDigest for this active epoch.", 400, "proof_verification_failed")
        )
      }
      if (!HEX_64_RE.test(input.providerPubkey) || input.checkerVerdictEvents.length === 0) {
        return yield* Effect.fail(
          ctx.makeError("Valid providerPubkey and >= 1 signed checker verdict event required.", 400, "invalid_input")
        )
      }

      const passCheckers = new Set<string>()
      const strikeCheckers = new Set<string>()
      let primaryStrikeEvent: SignedNostrEvent | null = null

      for (const ev of input.checkerVerdictEvents) {
        const parsed = parseAndVerifyPylonVerdictEvent(ev)
        if (!parsed.ok) {
          return yield* Effect.fail(
            ctx.makeError(
              `Invalid blind canary checker verdict event (${parsed.reason}).`,
              400,
              parsed.reason === "invalid_signature"
                ? "invalid_signature"
                : parsed.reason === "self_check_forbidden"
                  ? "self_report_forbidden"
                  : "invalid_input"
            )
          )
        }
        if (
          parsed.body.provider_pubkey !== input.providerPubkey ||
          parsed.body.receipt_id !== input.receiptId ||
          parsed.body.at_level !== input.atLevel
        ) {
          return yield* Effect.fail(
            ctx.makeError(
              "Blind canary checker verdict does not match target providerPubkey, receiptId, or atLevel.",
              400,
              "invalid_input"
            )
          )
        }
        if (parsed.body.verdict === "PA_VERDICT_STRIKE") {
          strikeCheckers.add(ev.pubkey)
          if (primaryStrikeEvent === null) primaryStrikeEvent = ev
        } else {
          passCheckers.add(ev.pubkey)
        }
      }

      if (strikeCheckers.size >= BLIND_CANARY_MIN_STRIKE_CHECKERS && primaryStrikeEvent !== null) {
        const strikeReason =
          input.reason?.trim() || `blind_canary_contradicted:${epochId}:${promptDigest.slice(0, 12)}`
        const rev = yield* revokePylonStrike({
          strikeVerdictEvent: primaryStrikeEvent,
          reason: strikeReason,
          allowNoPriorAward: true,
          nowMs
        })
        return {
          ok: true,
          epochId,
          promptDigest,
          providerPubkey: input.providerPubkey,
          outcome: "contradicted",
          verdict: "PA_VERDICT_STRIKE",
          distinctPassCheckers: Array.from(passCheckers),
          distinctStrikeCheckers: Array.from(strikeCheckers),
          strikeRecorded: true,
          activeStrikes: rev.activeStrikes,
          cooldownUntilMs: rev.cooldownUntilMs,
          revokedAwardIds: rev.revokedAwardIds,
          revocationEvents: rev.revocationEvents
        }
      }

      const activeCooldown = yield* getActivePeerStrikeCooldown(input.providerPubkey, nowMs)
      if (strikeCheckers.size > 0) {
        return {
          ok: true,
          epochId,
          promptDigest,
          providerPubkey: input.providerPubkey,
          outcome: "pending_corroboration",
          verdict: "PA_VERDICT_PENDING",
          distinctPassCheckers: Array.from(passCheckers),
          distinctStrikeCheckers: Array.from(strikeCheckers),
          strikeRecorded: false,
          activeStrikes: activeCooldown?.strikes ?? 0,
          cooldownUntilMs: activeCooldown?.cooldownUntilMs ?? null,
          revokedAwardIds: [],
          revocationEvents: []
        }
      }

      return {
        ok: true,
        epochId,
        promptDigest,
        providerPubkey: input.providerPubkey,
        outcome: "passed",
        verdict: "PA_VERDICT_PASS",
        distinctPassCheckers: Array.from(passCheckers),
        distinctStrikeCheckers: [],
        strikeRecorded: false,
        activeStrikes: activeCooldown?.strikes ?? 0,
        cooldownUntilMs: activeCooldown?.cooldownUntilMs ?? null,
        revokedAwardIds: [],
        revocationEvents: []
      }
    })

  return {
    recordPylonAward,
    revokePylonStrike,
    getActivePeerStrikeCooldown,
    registerBlindCanaryEpoch,
    getBlindCanaryEpoch,
    retireBlindCanaryEpoch,
    adjudicateBlindCanary,
    resolveIdentityAccountByPubkey,
    computePersistedPylonXpForPubkey
  }
}
