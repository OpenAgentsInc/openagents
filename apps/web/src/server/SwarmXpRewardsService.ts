// Firm reason: 6 (Server Effect Service implementing NIP-XP swarm-seed verification, active BEP 52 Merkle challenges, blind canary adjudication, 7-day strike cooldowns, signed 1985/3193/3194 events, and ACID Pro USD credit settlement #14534 #14536 #14661)
import crypto from "node:crypto"
import { Clock, Context, Data, Effect, Layer } from "effect"
import {
  base64ToBytes,
  BEP52_BLOCK_BYTES,
  buildSwarmCheckLabelEvent,
  buildSwarmQuestCoordinate,
  buildSwarmRevocationEvent,
  buildSwarmSeedAwardEvent,
  buildSwarmSeedQuestEvent,
  classifySwarmModelTier,
  computeProofBatchDigest,
  computeSwarmQuestXp,
  computeTrainerLevel,
  computeWeeklySwarmRewardMicros,
  deriveSwarmSeedUniquenessKey,
  deriveSwarmXpLedger,
  evaluateSwarmSeedChecks,
  formatUtcIsoWeekEpoch,
  generateNostrKeypair,
  getPublicKeyHex,
  SWARM_SEED_MILESTONES,
  SWARM_XP_CREDIT_EXPIRY_MS,
  SWARM_XP_DEFAULT_CHALLENGE_BLOCKS,
  SWARM_XP_GLOBAL_MONTHLY_POOL_MICROS,
  SWARM_XP_KINDS,
  SWARM_XP_MAX_BURST_MS,
  SWARM_XP_MONTHLY_ACCOUNT_CAP_MICROS,
  verifyBep52BlockProof,
  verifyNostrEvent,
  type Bep52BlockProof,
  type SwarmCheckLabelBody,
  type SwarmSeedQuestBody,
  type SwarmXpGrantRecord,
  type SwarmXpQuestProgress,
  type SwarmXpStatusSnapshot
} from "@openagentsinc/shared/swarm-xp.ts"
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  BLIND_CANARY_MIN_STRIKE_CHECKERS,
  canonicalizeCanaryPrompt,
  computeBlindCanaryDigestHex,
  createBlindCanaryCorpus,
  createPylonXpHandlers,
  normalizeOaciAtLevelToPylonAtLevel,
  PYLON_STRIKE_COOLDOWN_DAYS,
  PYLON_STRIKE_COOLDOWN_MS,
  type AdjudicateBlindCanaryInput,
  type AdjudicateBlindCanaryResult,
  type BlindCanaryEpochPublicView,
  type ConvexIdentityLinkDoc,
  type ConvexRewardEpochDoc,
  type ConvexVerifiedAwardDoc,
  type OaciBlindUsageEvidence,
  type PeerStrikeCooldownRecord,
  type PylonStrikeRevokeInput,
  type PylonStrikeRevokeResult,
  type PylonXpAwardInput,
  type PylonXpAwardResult,
  type RecordVerifiedAwardConvexResult,
  type RegisterBlindCanaryEpochInput,
  type ReserveEpochBudgetConvexResult,
  type RetireBlindCanaryEpochInput,
  type RevokeVerifiedAwardConvexResult,
  type StoredBlindCanaryEpoch,
  type StoredPylonAwardRecord,
  type UpsertIdentityLinkConvexResult
} from "./PylonXpRewardsHelper.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "./CreditLedgerService.ts"
import { makeNostrRelayPublisher, type NostrRelayPublisherApi } from "./lib/nostrRelayPublisher.ts"

export type SwarmXpErrorCode =
  | "invalid_input"
  | "invalid_signature"
  | "not_linked"
  | "already_linked_elsewhere"
  | "sybil_limit_reached"
  | "quest_not_found"
  | "challenge_not_found"
  | "challenge_expired"
  | "burst_deadline_exceeded"
  | "proof_verification_failed"
  | "budget_pool_exhausted"
  | "monthly_cap_reached"
  | "award_not_found"
  | "credits_unavailable"
  | "self_report_forbidden"
  | "strike_verdict_rejected"
  | "promo_claims_halted"
  | "insufficient_buyer_balance"
  | "uncorroborated_verdict"

export class SwarmXpError extends Data.TaggedError("SwarmXpError")<{
  readonly status: number
  readonly code: SwarmXpErrorCode
  readonly message: string
}> {
  constructor(message: string, status = 400, code: SwarmXpErrorCode = "invalid_input") {
    super({ message, status, code })
  }
}

export interface SwarmXpCatalogQuestConfig {
  readonly questId: string
  readonly title: string
  readonly btmh: string
  readonly piecesRoot: string
  readonly expectedBytes: number
  readonly observedSeeders: number
  readonly minPasses?: number | undefined
  readonly minDistinctDays?: number | undefined
  readonly maxFailRatioBps?: number | undefined
  readonly minSpacingSec?: number | undefined
  readonly epoch?: string | undefined
}

export interface SwarmXpChallengeIssued {
  readonly challengeId: string
  readonly challengeNonce: string
  readonly btmh: string
  readonly piecesRoot: string
  readonly totalBlocks: number
  readonly blockIndices: ReadonlyArray<number>
  readonly epoch: string
  readonly issuedAtMs: number
  readonly expiresAtMs: number
  readonly maxBurstMs: number
}

export interface SwarmXpChallengeSubmitResult {
  readonly ok: boolean
  readonly verdict: "seed-pass" | "seed-fail"
  readonly reason?: string | undefined
  readonly checkEvent: SignedNostrEvent
  readonly burstMs: number
  readonly blocksVerified: number
  readonly awardedEvent: SignedNostrEvent | null
  readonly status: SwarmXpStatusSnapshot
}

export interface SwarmXpClaimResult {
  readonly ok: boolean
  readonly grantedMicros: number
  readonly newGrants: ReadonlyArray<SwarmXpGrantRecord>
  readonly skippedReasons: ReadonlyArray<string>
  readonly status: SwarmXpStatusSnapshot
}

export interface SwarmXpRevokeResult {
  readonly ok: boolean
  readonly revocationEvent: SignedNostrEvent
  readonly clawedBackMicros: number
}

export {
  BLIND_CANARY_MIN_STRIKE_CHECKERS,
  canonicalizeCanaryPrompt,
  computeBlindCanaryDigestHex,
  createBlindCanaryCorpus,
  normalizeOaciAtLevelToPylonAtLevel,
  PYLON_STRIKE_COOLDOWN_DAYS,
  PYLON_STRIKE_COOLDOWN_MS
}

export interface PylonRouterReputationSnapshot {
  readonly pylonPubkey: string
  readonly pylonXp: number
  readonly pylonXpLevel: number
  readonly strikes: number
  readonly cooldownUntilMs: number | null
}

export type {
  AdjudicateBlindCanaryInput,
  AdjudicateBlindCanaryResult,
  BlindCanaryEpochPublicView,
  OaciBlindUsageEvidence,
  PeerStrikeCooldownRecord,
  PylonStrikeRevokeInput,
  PylonStrikeRevokeResult,
  PylonXpAwardInput,
  PylonXpAwardResult,
  RegisterBlindCanaryEpochInput,
  RetireBlindCanaryEpochInput
}

interface LinkedSeederRecord {
  readonly accountId: string
  readonly seederPubkey: string
  readonly githubUserId: string | null
  readonly linkEvent: SignedNostrEvent
  readonly linkedAtMs: number
}

interface PendingChallengeRecord {
  readonly challengeId: string
  readonly challengeNonce: string
  readonly accountId: string
  readonly seederPubkey: string
  readonly btmh: string
  readonly piecesRoot: string
  readonly totalBlocks: number
  readonly blockIndices: ReadonlyArray<number>
  readonly epoch: string
  readonly issuedAtMs: number
  readonly expiresAtMs: number
  consumed: boolean
}

interface StoredQuestRecord {
  readonly event: SignedNostrEvent
  readonly body: SwarmSeedQuestBody
  readonly coordinate: string
  readonly expectedBytes: number
  readonly observedSeeders: number
}

interface StoredGrantRecord {
  readonly grantId: string
  readonly accountId: string
  readonly githubUserId: string | null
  readonly grantType: string
  readonly reason: string
  readonly amountMicros: number
  readonly grantedAtMs: number
  readonly expiresAtMs: number
  readonly awardEventId: string | null
  readonly monthKey: string
  revoked: boolean
}

const DEFAULT_PINNED_SWARM_MODELS: ReadonlyArray<Omit<SwarmXpCatalogQuestConfig, "questId">> = [
  {
    title: "Seed Qwen4-35B-A3B Q4_K_M",
    btmh: "d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c",
    piecesRoot: "4689736b18cb45291bb85217a07074e5de390fe24843d8990f63da865063505f",
    expectedBytes: 36_007_915_136,
    observedSeeders: 4
  },
  {
    title: "Seed Inkling-2-Mini IQ4_NL",
    btmh: "d42ed89f2fcc53c10eb110b9f240b3a651f45c0ecf316181e31a040a73744727",
    piecesRoot: "df73a7d7d3d31c69e89d164170d70f5b92bf5a716b81ffe3b6480e48d0daade5",
    expectedBytes: 17_627_940_768,
    observedSeeders: 3
  },
  {
    title: "Seed Parakeet TDT 0.6B v3",
    btmh: "c45e82eef22177cd4689736b18cb45291bb85217a07074e5de390fe24843d899",
    piecesRoot: "c45e82eef22177cd4689736b18cb45291bb85217a07074e5de390fe24843d899",
    expectedBytes: 2_510_000_000,
    observedSeeders: 2
  }
]

const HEX_64_RE = /^[0-9a-f]{64}$/
const CHALLENGE_TTL_MS = 30_000
const MAX_KEYS_PER_ACCOUNT = 4

const formatUtcMonthKey = (nowMs: number): string => {
  const d = new Date(nowMs)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`
}

const sampleDistinctBlockIndices = (totalBlocks: number, count: number): ReadonlyArray<number> => {
  const targetCount = Math.min(totalBlocks, Math.max(1, count))
  const chosen = new Set<number>()
  let attempts = 0
  while (chosen.size < targetCount && attempts < targetCount * 32) {
    attempts += 1
    chosen.add(crypto.randomInt(0, totalBlocks))
  }
  for (let i = 0; chosen.size < targetCount && i < totalBlocks; i++) {
    chosen.add(i)
  }
  return Array.from(chosen).sort((a, b) => a - b)
}

export interface SwarmXpRewardsServiceApi {
  readonly persistenceMode: "convex" | "memory"
  readonly hasOutboundPublisher?: boolean | undefined
  readonly refereePubkey: string
  readonly checkerPubkey: string
  readonly registerQuest: (
    cfg: SwarmXpCatalogQuestConfig,
    nowMs?: number
  ) => Effect.Effect<SignedNostrEvent, SwarmXpError>
  readonly linkSeederKey: (input: {
    readonly accountId: string
    readonly githubUserId?: string | null | undefined
    readonly linkEvent: SignedNostrEvent
    readonly nowMs?: number | undefined
  }) => Effect.Effect<{ readonly ok: true; readonly seederPubkey: string; readonly status: SwarmXpStatusSnapshot }, SwarmXpError>
  readonly createChallenge: (input: {
    readonly accountId: string
    readonly seederPubkey: string
    readonly btmh: string
    readonly totalBlocks?: number | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<SwarmXpChallengeIssued, SwarmXpError>
  readonly submitChallengeProof: (input: {
    readonly accountId: string
    readonly challengeId: string
    readonly proofs: ReadonlyArray<Bep52BlockProof>
    readonly responseEvent: SignedNostrEvent
    readonly reportedBurstMs?: number | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<SwarmXpChallengeSubmitResult, SwarmXpError>
  readonly claimRewards: (input: {
    readonly accountId: string
    readonly githubUserId?: string | null | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<SwarmXpClaimResult, SwarmXpError>
  readonly revokeAward: (input: {
    readonly awardEventId: string
    readonly reason: string
    readonly nowMs?: number | undefined
  }) => Effect.Effect<SwarmXpRevokeResult, SwarmXpError>
  readonly recordPylonAward: (
    input: PylonXpAwardInput
  ) => Effect.Effect<PylonXpAwardResult, SwarmXpError>
  readonly revokePylonStrike: (
    input: PylonStrikeRevokeInput
  ) => Effect.Effect<PylonStrikeRevokeResult, SwarmXpError>
  readonly getActivePeerStrikeCooldown: (
    providerPubkey: string,
    nowMs?: number
  ) => Effect.Effect<PeerStrikeCooldownRecord | null>
  readonly getPeerStrikeCount: (
    providerPubkey: string,
    nowMs?: number
  ) => Effect.Effect<number>
  readonly getPylonRouterReputation: (
    providerPubkey: string,
    nowMs?: number
  ) => Effect.Effect<PylonRouterReputationSnapshot, SwarmXpError>
  readonly registerBlindCanaryEpoch: (
    input: RegisterBlindCanaryEpochInput
  ) => Effect.Effect<BlindCanaryEpochPublicView, SwarmXpError>
  readonly getBlindCanaryEpoch: (
    epochId: string
  ) => Effect.Effect<BlindCanaryEpochPublicView | null>
  readonly retireBlindCanaryEpoch: (
    input: RetireBlindCanaryEpochInput
  ) => Effect.Effect<BlindCanaryEpochPublicView, SwarmXpError>
  readonly adjudicateBlindCanary: (
    input: AdjudicateBlindCanaryInput
  ) => Effect.Effect<AdjudicateBlindCanaryResult, SwarmXpError>
  readonly getAccountStatus: (
    accountId: string,
    nowMs?: number
  ) => Effect.Effect<SwarmXpStatusSnapshot, SwarmXpError>
  readonly resolveAccountIdByPubkey?: (
    seederPubkey: string
  ) => Effect.Effect<string | null, SwarmXpError>
}

export interface SwarmXpRewardsServiceOptions {
  readonly refereePrivateKeyHex?: string | undefined
  readonly checkerPrivateKeyHex?: string | undefined
  readonly monthlyAccountCapMicros?: number | undefined
  readonly globalMonthlyPoolMicros?: number | undefined
  readonly defaultMinPasses?: number | undefined
  readonly defaultMinDistinctDays?: number | undefined
  readonly defaultMinSpacingSec?: number | undefined
  readonly now?: (() => number) | undefined
  readonly convexAdmin?: Pick<ConvexAdminClientApi, "query" | "mutation"> | undefined
  readonly nostrPublisher?: Pick<NostrRelayPublisherApi, "publishSignedEvent"> | undefined
}

export class SwarmXpRewardsService extends Context.Service<
  SwarmXpRewardsService,
  SwarmXpRewardsServiceApi
>()("@openagentsinc/web/SwarmXpRewardsService") {
  static make(
    creditLedger: CreditLedgerServiceApi,
    options: SwarmXpRewardsServiceOptions = {}
  ): SwarmXpRewardsServiceApi {
    const refPriv =
      options.refereePrivateKeyHex && HEX_64_RE.test(options.refereePrivateKeyHex)
        ? options.refereePrivateKeyHex
        : generateNostrKeypair().privateKeyHex
    const chkPriv =
      options.checkerPrivateKeyHex && HEX_64_RE.test(options.checkerPrivateKeyHex)
        ? options.checkerPrivateKeyHex
        : generateNostrKeypair().privateKeyHex

    const refereePubkey = getPublicKeyHex(refPriv)
    const checkerPubkey = getPublicKeyHex(chkPriv)
    const monthlyAccountCapMicros =
      options.monthlyAccountCapMicros ?? SWARM_XP_MONTHLY_ACCOUNT_CAP_MICROS
    const globalMonthlyPoolMicros =
      options.globalMonthlyPoolMicros ?? SWARM_XP_GLOBAL_MONTHLY_POOL_MICROS
    const defaultMinPasses = options.defaultMinPasses ?? 12
    const defaultMinDistinctDays = options.defaultMinDistinctDays ?? 4
    const defaultMinSpacingSec = options.defaultMinSpacingSec ?? 1_200
    const resolveNowMs = (explicitNowMs?: number): Effect.Effect<number> =>
      explicitNowMs !== undefined
        ? Effect.succeed(explicitNowMs)
        : options.now !== undefined
          ? Effect.sync(options.now)
          : Clock.currentTimeMillis
    const convexAdmin = options.convexAdmin
    const persistenceMode: "convex" | "memory" = convexAdmin ? "convex" : "memory"

    const mapConvexErr =
      (op: string) =>
      (err: unknown): SwarmXpError =>
        new SwarmXpError(
          `Swarm XP persistence (${op}) failed: ${err instanceof Error ? err.message : String(err)}`,
          503,
          "credits_unavailable"
        )

    const linksByPubkey = new Map<string, LinkedSeederRecord>()
    const pubkeysByAccount = new Map<string, Set<string>>()
    const accountByGithubId = new Map<string, string>()

    const questsById = new Map<string, StoredQuestRecord>()
    const questsByEpochBtmh = new Map<string, StoredQuestRecord>()
    const checks: Array<SignedNostrEvent> = []
    const awards: Array<SignedNostrEvent> = []
    const revocations: Array<SignedNostrEvent> = []
    const pylonAwardsById = new Map<string, StoredPylonAwardRecord>()
    const pylonAwardsByUniquenessKey = new Map<string, StoredPylonAwardRecord>()
    const revokedPylonAwardIds = new Set<string>()
    const promoHaltedAccounts = new Set<string>()
    const peerStrikeCooldowns = new Map<string, PeerStrikeCooldownRecord>()
    const blindCanaryEpochs = new Map<string, StoredBlindCanaryEpoch>()
    const buyerFundedPayoutsByGrantId = new Map<
      string,
      { readonly accountId: string; readonly amountMicros: number; readonly receiptId: string }
    >()
    const pendingChallenges = new Map<string, PendingChallengeRecord>()
    const grantsById = new Map<string, StoredGrantRecord>()

    interface HydratedAccountConvexState {
      readonly persistedAwards: ReadonlyArray<ConvexVerifiedAwardDoc>
      readonly rewardEpoch: ConvexRewardEpochDoc | null
    }

    const hydrateIdentityLinksFromConvex = (
      accountId: string
    ): Effect.Effect<void, SwarmXpError> => {
      if (!convexAdmin) return Effect.void
      return convexAdmin
        .query<ReadonlyArray<ConvexIdentityLinkDoc>>("swarmXp:listIdentityLinksByAccountInternal", {
          accountId
        })
        .pipe(
          Effect.mapError(mapConvexErr("listIdentityLinksByAccountInternal")),
          Effect.map((rows) => {
            const acctKeys = pubkeysByAccount.get(accountId) ?? new Set<string>()
            for (const row of rows) {
              acctKeys.add(row.seederPubkey)
              if (row.githubUserId && row.githubUserId.trim().length > 0) {
                accountByGithubId.set(row.githubUserId.trim(), row.accountId)
              }
              if (!linksByPubkey.has(row.seederPubkey)) {
                let parsedEvent: SignedNostrEvent | null = null
                try {
                  parsedEvent = JSON.parse(row.linkEventJson) as SignedNostrEvent
                } catch {
                  parsedEvent = null
                }
                if (parsedEvent) {
                  linksByPubkey.set(row.seederPubkey, {
                    accountId: row.accountId,
                    seederPubkey: row.seederPubkey,
                    githubUserId: row.githubUserId ?? null,
                    linkEvent: parsedEvent,
                    linkedAtMs: row.linkedAtMs
                  })
                }
              }
            }
            if (acctKeys.size > 0) {
              pubkeysByAccount.set(accountId, acctKeys)
            }
          })
        )
    }

    const hydrateAccountFromConvex = (
      accountId: string,
      monthKey: string
    ): Effect.Effect<HydratedAccountConvexState, SwarmXpError> => {
      if (!convexAdmin) {
        return Effect.succeed({ persistedAwards: [], rewardEpoch: null })
      }
      return Effect.gen(function*() {
        yield* hydrateIdentityLinksFromConvex(accountId)
        const persistedAwards = yield* convexAdmin
          .query<ReadonlyArray<ConvexVerifiedAwardDoc>>("swarmXp:listVerifiedAwardsByAccountInternal", {
            accountId
          })
          .pipe(Effect.mapError(mapConvexErr("listVerifiedAwardsByAccountInternal")))
        const rewardEpoch = yield* convexAdmin
          .query<ConvexRewardEpochDoc | null>("swarmXp:getRewardEpochInternal", {
            monthKey
          })
          .pipe(Effect.mapError(mapConvexErr("getRewardEpochInternal")))
        const ledgerPage = yield* creditLedger.listLedgerEntries(accountId, { limit: 100 })
        for (const entry of ledgerPage.entries) {
          if (entry.kind !== "grant" || !entry.grantId) {
            continue
          }
          if (entry.grantId.startsWith("pylon_buyer_payout:")) {
            if (!buyerFundedPayoutsByGrantId.has(entry.grantId)) {
              buyerFundedPayoutsByGrantId.set(entry.grantId, {
                accountId,
                amountMicros: entry.amountMicros,
                receiptId: entry.grantId.split(":")[1] ?? ""
              })
            }
            continue
          }
          if (!entry.grantId.startsWith("swarm_xp:")) {
            continue
          }
          if (!grantsById.has(entry.grantId)) {
            const grantType = entry.grantId.startsWith("swarm_xp:milestone:")
              ? "swarm_seed_milestone"
              : "swarm_seed_epoch"
            grantsById.set(entry.grantId, {
              grantId: entry.grantId,
              accountId,
              githubUserId: null,
              grantType,
              reason: entry.reason,
              amountMicros: entry.amountMicros,
              grantedAtMs: entry.createdAtMs,
              expiresAtMs: entry.createdAtMs + SWARM_XP_CREDIT_EXPIRY_MS,
              awardEventId: null,
              monthKey: formatUtcMonthKey(entry.createdAtMs),
              revoked: false
            })
          }
        }
        return { persistedAwards, rewardEpoch }
      })
    }

    const ensureDefaultQuestsForEpoch = (nowMs: number): string => {
      const epoch = formatUtcIsoWeekEpoch(nowMs)
      const nowSec = Math.floor(nowMs / 1000)
      const opensAt = nowSec - 86_400
      const closesAt = nowSec + 8 * 86_400
      for (let i = 0; i < DEFAULT_PINNED_SWARM_MODELS.length; i++) {
        const m = DEFAULT_PINNED_SWARM_MODELS[i]!
        const key = `${epoch}:${m.btmh}`
        if (questsByEpochBtmh.has(key)) continue
        const xp = computeSwarmQuestXp(m.expectedBytes, m.observedSeeders)
        const questBody: SwarmSeedQuestBody = {
          v: 1,
          requires: [],
          type: "quest",
          id: `swarm.catalog-${i + 1}.${epoch.toLowerCase()}`,
          version: 1,
          season: {
            id: `swarm-${epoch.toLowerCase()}`,
            opens_at: opensAt,
            closes_at: closesAt
          },
          title: `${m.title} (${epoch})`,
          objective: `Keep verified ${m.title} available on the PirateFace BEP 52 swarm and pass independent randomized 16 KiB Merkle block checks.`,
          completions: "per-awardee",
          max_awards: 5_000,
          acceptance: {
            rule: "swarm-seed",
            btmh: m.btmh,
            pieces_root: m.piecesRoot,
            epoch,
            checkers: [checkerPubkey],
            min_passes: defaultMinPasses,
            min_distinct_days: defaultMinDistinctDays,
            max_fail_ratio_bps: 1500,
            min_delivery_receipts: 0,
            min_spacing_sec: defaultMinSpacingSec
          },
          reference: null,
          award: { seeder: xp }
        }
        const ev = buildSwarmSeedQuestEvent(refPriv, questBody, opensAt)
        const rec: StoredQuestRecord = {
          event: ev,
          body: questBody,
          coordinate: buildSwarmQuestCoordinate(refereePubkey, questBody.id, questBody.version),
          expectedBytes: m.expectedBytes,
          observedSeeders: m.observedSeeders
        }
        questsById.set(ev.id, rec)
        questsByEpochBtmh.set(key, rec)
      }
      return epoch
    }

    const computeLedger = () =>
      deriveSwarmXpLedger({
        trustedReferees: [refereePubkey],
        questEvents: Array.from(questsById.values()).map((q) => q.event),
        checkEvents: checks,
        awardEvents: awards,
        revocationEvents: revocations
      })

    const computeMonthlyDisbursedForAccount = (accountId: string, monthKey: string): number => {
      let sum = 0
      for (const g of grantsById.values()) {
        if (!g.revoked && g.accountId === accountId && g.monthKey === monthKey) {
          sum += g.amountMicros
        }
      }
      return sum
    }

    const computeGlobalMonthlyDisbursed = (monthKey: string): number => {
      let sum = 0
      for (const g of grantsById.values()) {
        if (!g.revoked && g.monthKey === monthKey) {
          sum += g.amountMicros
        }
      }
      return sum
    }

    const computeEligibleUnclaimedGrants = (
      accountId: string,
      nowMs: number,
      hydrated: HydratedAccountConvexState = { persistedAwards: [], rewardEpoch: null }
    ) => {
      const epoch = ensureDefaultQuestsForEpoch(nowMs)
      const monthKey = formatUtcMonthKey(nowMs)
      const ledger = computeLedger()
      const keys = Array.from(pubkeysByAccount.get(accountId) ?? [])
      const keySet = new Set(keys)

      const revokedIdSet = new Set<string>([
        ...ledger.revokedAwardIds,
        ...revokedPylonAwardIds
      ])
      let strikeRevokedOnAccount = promoHaltedAccounts.has(accountId)
      for (const row of hydrated.persistedAwards) {
        if (row.revokedAtMs !== undefined) {
          revokedIdSet.add(row.awardEventId)
          if (row.revocationReason?.startsWith("PA_VERDICT_STRIKE")) {
            strikeRevokedOnAccount = true
            promoHaltedAccounts.add(accountId)
          }
        }
      }

      interface CountedAccountAward {
        readonly awardEventId: string
        readonly questId: string
        readonly uniquenessKey: string
        readonly seederPubkey: string
        readonly btmh: string
        readonly epoch: string
        readonly xp: number
        readonly xpClass: "pirate" | "pylon"
      }

      const accountAwardsById = new Map<string, CountedAccountAward>()
      const seenUniqueness = new Set<string>()
      for (const a of ledger.countedAwards) {
        if (!keySet.has(a.seederPubkey) || revokedIdSet.has(a.awardEventId)) continue
        if (seenUniqueness.has(a.uniquenessKey)) continue
        seenUniqueness.add(a.uniquenessKey)
        accountAwardsById.set(a.awardEventId, {
          awardEventId: a.awardEventId,
          questId: a.questId,
          uniquenessKey: a.uniquenessKey,
          seederPubkey: a.seederPubkey,
          btmh: a.btmh,
          epoch: a.epoch,
          xp: a.xp,
          xpClass: "pirate"
        })
      }
      for (const pa of pylonAwardsById.values()) {
        if (pa.accountId !== accountId || revokedIdSet.has(pa.awardEventId)) continue
        if (accountAwardsById.has(pa.awardEventId) || seenUniqueness.has(pa.uniquenessKey)) continue
        seenUniqueness.add(pa.uniquenessKey)
        accountAwardsById.set(pa.awardEventId, {
          awardEventId: pa.awardEventId,
          questId: pa.rule,
          uniquenessKey: pa.uniquenessKey,
          seederPubkey: pa.awardeePubkey,
          btmh: pa.receiptId,
          epoch: pa.epoch,
          xp: pa.xp,
          xpClass: "pylon"
        })
      }
      for (const row of hydrated.persistedAwards) {
        if (row.revokedAtMs !== undefined || revokedIdSet.has(row.awardEventId)) continue
        if (accountAwardsById.has(row.awardEventId) || seenUniqueness.has(row.uniquenessKey)) continue
        seenUniqueness.add(row.uniquenessKey)
        accountAwardsById.set(row.awardEventId, {
          awardEventId: row.awardEventId,
          questId: row.questId,
          uniquenessKey: row.uniquenessKey,
          seederPubkey: row.seederPubkey,
          btmh: row.btmh,
          epoch: row.epoch,
          xp: row.xp,
          xpClass: row.xpClass === "pylon" ? "pylon" : "pirate"
        })
      }

      const accountAwards = Array.from(accountAwardsById.values())
      let totalXp = 0
      let weeklyXp = 0
      let pirateXp = 0
      let pylonXp = 0
      let pylonAwardsCount = 0
      for (const a of accountAwards) {
        totalXp += a.xp
        if (a.xpClass === "pylon") {
          pylonXp += a.xp
          pylonAwardsCount += 1
        } else {
          pirateXp += a.xp
        }
        if (a.epoch === epoch) {
          weeklyXp += a.xp
        }
      }

      let buyerFundedPayoutMicros = 0
      for (const bp of buyerFundedPayoutsByGrantId.values()) {
        if (bp.accountId === accountId) {
          buyerFundedPayoutMicros += bp.amountMicros
        }
      }

      const candidates: Array<{
        readonly grantId: string
        readonly grantType: string
        readonly reason: string
        readonly amountMicros: number
        readonly awardEventId: string | null
      }> = []

      const latestAwardId = accountAwards[accountAwards.length - 1]?.awardEventId ?? null

      // 1. One-time milestones
      for (const ms of SWARM_SEED_MILESTONES) {
        if (totalXp >= ms.requiredSwarmXp) {
          const grantId = `swarm_xp:milestone:${ms.id}:${accountId}`
          if (!grantsById.has(grantId)) {
            candidates.push({
              grantId,
              grantType: "swarm_seed_milestone",
              reason: `Swarm Seeding Milestone: ${ms.title}`,
              amountMicros: ms.rewardMicros,
              awardEventId: latestAwardId
            })
          }
        }
      }

      // 2. Weekly recurring epoch stipend
      const weeklyMicros = computeWeeklySwarmRewardMicros(weeklyXp)
      if (weeklyMicros > 0) {
        const grantId = `swarm_xp:epoch:${epoch}:${accountId}`
        if (!grantsById.has(grantId)) {
          candidates.push({
            grantId,
            grantType: "swarm_seed_epoch",
            reason: `Swarm Seeding Epoch Stipend (${epoch})`,
            amountMicros: weeklyMicros,
            awardEventId: latestAwardId
          })
        }
      }

      const accountMonthlyEarned = computeMonthlyDisbursedForAccount(accountId, monthKey)
      const globalMonthlyUsed =
        hydrated.rewardEpoch !== null
          ? hydrated.rewardEpoch.disbursedMicros
          : computeGlobalMonthlyDisbursed(monthKey)
      const effectiveGlobalPool =
        hydrated.rewardEpoch !== null ? hydrated.rewardEpoch.budgetMicros : globalMonthlyPoolMicros
      const epochClosed = hydrated.rewardEpoch !== null && hydrated.rewardEpoch.status !== "open"
      let remainingAccountCap = Math.max(0, monthlyAccountCapMicros - accountMonthlyEarned)
      let remainingGlobalPool = epochClosed
        ? 0
        : Math.max(0, effectiveGlobalPool - globalMonthlyUsed)

      let claimableRewardMicros = 0
      const boundedCandidates: typeof candidates = []
      if (!strikeRevokedOnAccount) {
        for (const c of candidates) {
          const allowed = Math.min(c.amountMicros, remainingAccountCap, remainingGlobalPool)
          if (allowed > 0) {
            boundedCandidates.push({ ...c, amountMicros: allowed })
            claimableRewardMicros += allowed
            remainingAccountCap -= allowed
            remainingGlobalPool -= allowed
          }
        }
      }

      return {
        epoch,
        monthKey,
        ledger,
        keys,
        totalXp,
        weeklyXp,
        pirateXp,
        pylonXp,
        pylonAwardsCount,
        promoClaimsHalted: strikeRevokedOnAccount,
        buyerFundedPayoutMicros,
        accountAwards,
        revokedAwardsCount: revokedIdSet.size,
        accountMonthlyEarned,
        globalPoolRemainingMicros: epochClosed
          ? 0
          : Math.max(0, effectiveGlobalPool - globalMonthlyUsed),
        claimableRewardMicros,
        candidates: boundedCandidates
      }
    }

    const buildStatusSnapshot = (
      accountId: string,
      nowMs: number
    ): Effect.Effect<SwarmXpStatusSnapshot, SwarmXpError> =>
      Effect.gen(function*() {
        const hydrated = yield* hydrateAccountFromConvex(accountId, formatUtcMonthKey(nowMs))
        const state = computeEligibleUnclaimedGrants(accountId, nowMs, hydrated)
        const levelInfo = computeTrainerLevel(state.totalXp)
        const balanceSummary = yield* creditLedger.getAccountSummary(accountId, nowMs)

        const activeQuests = Array.from(questsByEpochBtmh.values()).filter(
          (q) => q.body.acceptance.epoch === state.epoch
        )
        const questProgress: Array<SwarmXpQuestProgress> = activeQuests.map((q) => {
          let bestPass = 0
          let bestDays = 0
          let awardEventId: string | null = null
          for (const pk of state.keys) {
            const ev = evaluateSwarmSeedChecks({
              quest: q.body,
              seederPubkey: pk,
              checkEvents: checks
            })
            if (ev.passCount > bestPass) bestPass = ev.passCount
            if (ev.distinctDays > bestDays) bestDays = ev.distinctDays
            const found = state.accountAwards.find(
              (a) =>
                a.seederPubkey === pk &&
                (a.questId === q.event.id ||
                  (a.epoch === q.body.acceptance.epoch && a.btmh === q.body.acceptance.btmh))
            )
            if (found) awardEventId = found.awardEventId
          }
          return {
            questId: q.body.id,
            title: q.body.title,
            btmh: q.body.acceptance.btmh,
            piecesRoot: q.body.acceptance.pieces_root,
            epoch: q.body.acceptance.epoch,
            tier: classifySwarmModelTier(q.expectedBytes),
            awardXp: q.body.award.seeder,
            passCount: bestPass,
            minPasses: q.body.acceptance.min_passes,
            distinctDays: bestDays,
            minDistinctDays: q.body.acceptance.min_distinct_days,
            awarded: awardEventId !== null,
            awardEventId
          }
        })

        const grants: Array<SwarmXpGrantRecord> = Array.from(grantsById.values())
          .filter((g) => g.accountId === accountId)
          .sort((a, b) => b.grantedAtMs - a.grantedAtMs)
          .map((g) => ({
            grantId: g.grantId,
            grantType: g.grantType,
            reason: g.reason,
            amountMicros: g.amountMicros,
            grantedAtMs: g.grantedAtMs,
            expiresAtMs: g.expiresAtMs,
            revoked: g.revoked
          }))

        return {
          accountId,
          epoch: state.epoch,
          refereePubkey,
          checkerPubkey,
          linkedSeederPubkeys: state.keys,
          totalXp: state.totalXp,
          weeklyXp: state.weeklyXp,
          level: levelInfo.level,
          curve: levelInfo.curve,
          currentLevelFloorXp: levelInfo.currentLevelFloorXp,
          nextLevelThresholdXp: levelInfo.nextLevelThresholdXp,
          progressRatio: levelInfo.progressRatio,
          quests: questProgress,
          verifiedAwardsCount: state.accountAwards.length,
          revokedAwardsCount: state.revokedAwardsCount,
          claimableRewardMicros: state.claimableRewardMicros,
          monthlyEarnedMicros: state.accountMonthlyEarned,
          monthlyCapMicros: monthlyAccountCapMicros,
          globalPoolRemainingMicros: state.globalPoolRemainingMicros,
          creditBalanceUsdMicros: balanceSummary.balanceUsdMicros,
          grants,
          pirateXp: state.pirateXp,
          pylonXp: state.pylonXp,
          pylonAwardsCount: state.pylonAwardsCount,
          promoClaimsHalted: state.promoClaimsHalted,
          buyerFundedPayoutMicros: state.buyerFundedPayoutMicros
        }
      })

    const registerQuest: SwarmXpRewardsServiceApi["registerQuest"] = (cfg, nowMsInput) =>
      Effect.gen(function*() {
        if (!HEX_64_RE.test(cfg.btmh) || !HEX_64_RE.test(cfg.piecesRoot)) {
          return yield* Effect.fail(
            new SwarmXpError("Invalid btmh or piecesRoot (must be 64 lowercase hex).", 400, "invalid_input")
          )
        }
        const nowMs = yield* resolveNowMs(nowMsInput)
        const epoch = cfg.epoch ?? formatUtcIsoWeekEpoch(nowMs)
        const nowSec = Math.floor(nowMs / 1000)
        const opensAt = nowSec - 86_400
        const closesAt = nowSec + 8 * 86_400
        const xp = computeSwarmQuestXp(cfg.expectedBytes, cfg.observedSeeders)
        const questBody: SwarmSeedQuestBody = {
          v: 1,
          requires: [],
          type: "quest",
          id: cfg.questId,
          version: 1,
          season: { id: `swarm-${epoch.toLowerCase()}`, opens_at: opensAt, closes_at: closesAt },
          title: cfg.title,
          objective: `Keep verified ${cfg.title} available on the PirateFace BEP 52 swarm and pass independent BEP 52 16 KiB Merkle block checks.`,
          completions: "per-awardee",
          max_awards: 5_000,
          acceptance: {
            rule: "swarm-seed",
            btmh: cfg.btmh,
            pieces_root: cfg.piecesRoot,
            epoch,
            checkers: [checkerPubkey],
            min_passes: cfg.minPasses ?? defaultMinPasses,
            min_distinct_days: cfg.minDistinctDays ?? defaultMinDistinctDays,
            max_fail_ratio_bps: cfg.maxFailRatioBps ?? 1500,
            min_delivery_receipts: 0,
            min_spacing_sec: cfg.minSpacingSec ?? defaultMinSpacingSec
          },
          reference: null,
          award: { seeder: xp }
        }
        const ev = buildSwarmSeedQuestEvent(refPriv, questBody, opensAt)
        const rec: StoredQuestRecord = {
          event: ev,
          body: questBody,
          coordinate: buildSwarmQuestCoordinate(refereePubkey, questBody.id, questBody.version),
          expectedBytes: cfg.expectedBytes,
          observedSeeders: cfg.observedSeeders
        }
        questsById.set(ev.id, rec)
        questsByEpochBtmh.set(`${epoch}:${cfg.btmh}`, rec)
        if (options.nostrPublisher) {
          yield* options.nostrPublisher.publishSignedEvent(ev).pipe(Effect.ignore)
        }
        return ev
      })

    const linkSeederKey: SwarmXpRewardsServiceApi["linkSeederKey"] = (input) =>
      Effect.gen(function*() {
        const nowMs = yield* resolveNowMs(input.nowMs)
        const ev = input.linkEvent
        if (ev.kind !== SWARM_XP_KINDS.keyLink || !verifyNostrEvent(ev).ok) {
          return yield* Effect.fail(
            new SwarmXpError("Invalid BIP-340 Schnorr signature on kind 13195 key link event.", 400, "invalid_signature")
          )
        }
        let body: Record<string, unknown>
        try {
          body = JSON.parse(ev.content) as Record<string, unknown>
        } catch {
          return yield* Effect.fail(new SwarmXpError("Malformed key link JSON.", 400, "invalid_input"))
        }
        if (body["v"] !== 1 || body["type"] !== "link") {
          return yield* Effect.fail(new SwarmXpError("Invalid key link body.", 400, "invalid_input"))
        }
        if (typeof body["account_id"] === "string" && body["account_id"] !== input.accountId) {
          return yield* Effect.fail(
            new SwarmXpError("Key link account_id does not match authenticated account.", 403, "invalid_input")
          )
        }
        const seederPubkey = ev.pubkey
        const existing = linksByPubkey.get(seederPubkey)
        if (existing && existing.accountId !== input.accountId) {
          return yield* Effect.fail(
            new SwarmXpError("Seeder key is already linked to another OpenAgents account.", 409, "already_linked_elsewhere")
          )
        }
        const ghId = input.githubUserId?.trim() || null
        if (ghId) {
          const owner = accountByGithubId.get(ghId)
          if (owner && owner !== input.accountId) {
            return yield* Effect.fail(
              new SwarmXpError("This GitHub identity is already linked to another Swarm XP account.", 409, "sybil_limit_reached")
            )
          }
          accountByGithubId.set(ghId, input.accountId)
        }
        const acctKeys = pubkeysByAccount.get(input.accountId) ?? new Set<string>()
        if (!acctKeys.has(seederPubkey) && acctKeys.size >= MAX_KEYS_PER_ACCOUNT) {
          return yield* Effect.fail(
            new SwarmXpError(`Maximum ${MAX_KEYS_PER_ACCOUNT} linked seeder keys per account.`, 400, "sybil_limit_reached")
          )
        }
        if (convexAdmin) {
          const upsertRes = yield* convexAdmin
            .mutation<UpsertIdentityLinkConvexResult>("swarmXp:upsertIdentityLinkInternal", {
              accountId: input.accountId,
              seederPubkey,
              ...(ghId ? { githubUserId: ghId } : {}),
              linkEventId: ev.id,
              linkEventJson: JSON.stringify(ev),
              linkedAtMs: nowMs,
              maxKeysPerAccount: MAX_KEYS_PER_ACCOUNT
            })
            .pipe(Effect.mapError(mapConvexErr("upsertIdentityLinkInternal")))
          if (!upsertRes.ok) {
            if (upsertRes.code === "already_linked_elsewhere") {
              return yield* Effect.fail(
                new SwarmXpError(
                  "Seeder key is already linked to another OpenAgents account.",
                  409,
                  "already_linked_elsewhere"
                )
              )
            }
            return yield* Effect.fail(
              new SwarmXpError(
                "Seeder key or GitHub identity limit reached for Swarm XP.",
                409,
                "sybil_limit_reached"
              )
            )
          }
        }
        acctKeys.add(seederPubkey)
        pubkeysByAccount.set(input.accountId, acctKeys)
        linksByPubkey.set(seederPubkey, {
          accountId: input.accountId,
          seederPubkey,
          githubUserId: ghId,
          linkEvent: ev,
          linkedAtMs: nowMs
        })
        const status = yield* buildStatusSnapshot(input.accountId, nowMs)
        return { ok: true as const, seederPubkey, status }
      })

    const createChallenge: SwarmXpRewardsServiceApi["createChallenge"] = (input) =>
      Effect.gen(function*() {
        const nowMs = yield* resolveNowMs(input.nowMs)
        const epoch = ensureDefaultQuestsForEpoch(nowMs)
        if (convexAdmin && !linksByPubkey.has(input.seederPubkey)) {
          yield* hydrateIdentityLinksFromConvex(input.accountId)
        }
        const link = linksByPubkey.get(input.seederPubkey)
        if (!link || link.accountId !== input.accountId) {
          return yield* Effect.fail(
            new SwarmXpError("Seeder pubkey is not linked to this account.", 403, "not_linked")
          )
        }
        const quest = questsByEpochBtmh.get(`${epoch}:${input.btmh}`)
        if (!quest) {
          return yield* Effect.fail(
            new SwarmXpError(`No active swarm-seed quest for btmh ${input.btmh} in ${epoch}.`, 404, "quest_not_found")
          )
        }
        const derivedTotalBlocks = Math.max(1, Math.ceil(quest.expectedBytes / BEP52_BLOCK_BYTES))
        const totalBlocks =
          input.totalBlocks && Number.isInteger(input.totalBlocks) && input.totalBlocks > 0
            ? input.totalBlocks
            : derivedTotalBlocks
        const blockCount = Math.min(SWARM_XP_DEFAULT_CHALLENGE_BLOCKS, totalBlocks)
        const challengeId = `chg_${crypto.randomBytes(12).toString("hex")}`
        const challengeNonce = crypto.randomBytes(16).toString("hex")
        const blockIndices = sampleDistinctBlockIndices(totalBlocks, blockCount)
        const expiresAtMs = nowMs + CHALLENGE_TTL_MS

        pendingChallenges.set(challengeId, {
          challengeId,
          challengeNonce,
          accountId: input.accountId,
          seederPubkey: input.seederPubkey,
          btmh: quest.body.acceptance.btmh,
          piecesRoot: quest.body.acceptance.pieces_root,
          totalBlocks,
          blockIndices,
          epoch,
          issuedAtMs: nowMs,
          expiresAtMs,
          consumed: false
        })
        if (convexAdmin) {
          yield* convexAdmin
            .mutation("swarmXp:createPendingChallengeInternal", {
              challengeId,
              challengeNonce,
              accountId: input.accountId,
              seederPubkey: input.seederPubkey,
              btmh: quest.body.acceptance.btmh,
              piecesRoot: quest.body.acceptance.pieces_root,
              totalBlocks,
              blockIndices: [...blockIndices],
              epoch,
              issuedAtMs: nowMs,
              expiresAtMs
            })
            .pipe(Effect.mapError(mapConvexErr("createPendingChallengeInternal")))
        }

        return {
          challengeId,
          challengeNonce,
          btmh: quest.body.acceptance.btmh,
          piecesRoot: quest.body.acceptance.pieces_root,
          totalBlocks,
          blockIndices,
          epoch,
          issuedAtMs: nowMs,
          expiresAtMs,
          maxBurstMs: SWARM_XP_MAX_BURST_MS
        }
      })

    const submitChallengeProof: SwarmXpRewardsServiceApi["submitChallengeProof"] = (input) =>
      Effect.gen(function*() {
        const nowMs = yield* resolveNowMs(input.nowMs)
        let ch = pendingChallenges.get(input.challengeId)
        if (convexAdmin) {
          const consumedRes = yield* convexAdmin
            .mutation<{
              readonly ok: boolean
              readonly code?: string | undefined
              readonly challenge: PendingChallengeRecord | null
            }>("swarmXp:consumePendingChallengeInternal", {
              challengeId: input.challengeId,
              accountId: input.accountId
            })
            .pipe(Effect.mapError(mapConvexErr("consumePendingChallengeInternal")))
          if (!consumedRes.ok || consumedRes.challenge === null) {
            return yield* Effect.fail(
              new SwarmXpError("Unknown, mismatched, or already consumed challengeId.", 404, "challenge_not_found")
            )
          }
          ch = { ...consumedRes.challenge, consumed: true }
          pendingChallenges.set(input.challengeId, ch)
        } else {
          if (!ch || ch.accountId !== input.accountId || ch.consumed) {
            return yield* Effect.fail(
              new SwarmXpError("Unknown, mismatched, or already consumed challengeId.", 404, "challenge_not_found")
            )
          }
          ch.consumed = true
        }

        const quest = questsByEpochBtmh.get(`${ch.epoch}:${ch.btmh}`)
        if (!quest) {
          return yield* Effect.fail(new SwarmXpError("Quest no longer active.", 404, "quest_not_found"))
        }

        const measuredWallMs = Math.max(0, nowMs - ch.issuedAtMs)
        const burstMs =
          input.reportedBurstMs !== undefined && Number.isFinite(input.reportedBurstMs)
            ? Math.max(measuredWallMs, Math.trunc(input.reportedBurstMs))
            : measuredWallMs

        let failReason: string | undefined
        let blocksVerified = 0

        if (nowMs > ch.expiresAtMs) {
          failReason = "challenge_expired"
        } else if (burstMs > SWARM_XP_MAX_BURST_MS) {
          failReason = "burst_deadline_exceeded"
        } else if (input.responseEvent.pubkey !== ch.seederPubkey || !verifyNostrEvent(input.responseEvent).ok) {
          failReason = "invalid_response_signature"
        } else {
          let respBody: Record<string, unknown> | null = null
          try {
            respBody = JSON.parse(input.responseEvent.content) as Record<string, unknown>
          } catch {
            respBody = null
          }
          const expectedDigest = computeProofBatchDigest(input.proofs)
          if (
            !respBody ||
            respBody["challenge_id"] !== ch.challengeId ||
            respBody["challenge_nonce"] !== ch.challengeNonce ||
            respBody["btmh"] !== ch.btmh ||
            respBody["pieces_root"] !== ch.piecesRoot ||
            respBody["proof_root_digest"] !== expectedDigest
          ) {
            failReason = "challenge_binding_mismatch"
          } else if (input.proofs.length !== ch.blockIndices.length) {
            failReason = "block_count_mismatch"
          } else {
            for (let i = 0; i < ch.blockIndices.length; i++) {
              const wantIdx = ch.blockIndices[i]!
              const proof = input.proofs[i]!
              if (proof.blockIndex !== wantIdx) {
                failReason = "block_index_mismatch"
                break
              }
              let blockBytes: Uint8Array
              try {
                blockBytes = base64ToBytes(proof.blockBase64)
              } catch {
                failReason = "invalid_block_base64"
                break
              }
              const ok = verifyBep52BlockProof({
                piecesRoot: ch.piecesRoot,
                totalBlocks: ch.totalBlocks,
                blockIndex: wantIdx,
                blockBytes,
                siblings: proof.siblings
              })
              if (!ok) {
                failReason = "merkle_proof_invalid"
                break
              }
              blocksVerified += 1
            }
          }
        }

        const verdict: "seed-pass" | "seed-fail" = failReason === undefined ? "seed-pass" : "seed-fail"
        const checkedAtSec = Math.floor(nowMs / 1000)
        const checkBody: SwarmCheckLabelBody = {
          v: 1,
          type: "swarm-check",
          btmh: ch.btmh,
          pieces_root: ch.piecesRoot,
          seeder: ch.seederPubkey,
          epoch: ch.epoch,
          checked_at: checkedAtSec,
          challenge_nonce: ch.challengeNonce,
          blocks_verified: blocksVerified,
          burst_ms: Math.min(60_000, burstMs),
          observed_seeders: quest.observedSeeders,
          verdict
        }
        const checkEvent = buildSwarmCheckLabelEvent(chkPriv, checkBody, checkedAtSec)
        checks.push(checkEvent)

        // Evaluate whether the seeder has now completed the quest -> issue signed 3193 award once.
        let awardedEvent: SignedNostrEvent | null = null
        if (verdict === "seed-pass") {
          const ukey = deriveSwarmSeedUniquenessKey(ch.epoch, ch.btmh, ch.seederPubkey)
          const currentLedger = computeLedger()
          const alreadyAwarded = currentLedger.countedAwards.some((a) => a.uniquenessKey === ukey)
          if (!alreadyAwarded) {
            const evalRes = evaluateSwarmSeedChecks({
              quest: quest.body,
              seederPubkey: ch.seederPubkey,
              checkEvents: checks
            })
            if (evalRes.qualified) {
              const evRefs = evalRes.qualifyingPassIds.slice(0, quest.body.acceptance.min_passes).map((id) => ({
                id,
                pubkey: checkerPubkey,
                kind: SWARM_XP_KINDS.checkLabel
              }))
              awardedEvent = buildSwarmSeedAwardEvent(
                refPriv,
                {
                  v: 1,
                  requires: [],
                  type: "award",
                  quest: {
                    id: quest.event.id,
                    pubkey: refereePubkey,
                    kind: SWARM_XP_KINDS.quest,
                    coordinate: quest.coordinate
                  },
                  key: ukey,
                  accepted_at: checkedAtSec,
                  evidence: evRefs,
                  awardees: [
                    {
                      role: "seeder",
                      pubkey: ch.seederPubkey,
                      xp: quest.body.award.seeder
                    }
                  ]
                },
                checkedAtSec
              )
              awards.push(awardedEvent)
              if (options.nostrPublisher) {
                yield* options.nostrPublisher.publishSignedEvent(awardedEvent).pipe(Effect.ignore)
              }
              if (convexAdmin) {
                yield* convexAdmin
                  .mutation<RecordVerifiedAwardConvexResult>("swarmXp:recordVerifiedAwardInternal", {
                    awardEventId: awardedEvent.id,
                    refereePubkey,
                    questId: quest.event.id,
                    questCoordinate: quest.coordinate,
                    uniquenessKey: ukey,
                    seederPubkey: ch.seederPubkey,
                    accountId: input.accountId,
                    btmh: ch.btmh,
                    epoch: ch.epoch,
                    xp: quest.body.award.seeder,
                    acceptedAtSec: checkedAtSec,
                    awardEventJson: JSON.stringify(awardedEvent),
                    createdAtMs: nowMs
                  })
                  .pipe(Effect.mapError(mapConvexErr("recordVerifiedAwardInternal")))
              }
            }
          }
        }

        const status = yield* buildStatusSnapshot(input.accountId, nowMs)
        return {
          ok: verdict === "seed-pass",
          verdict,
          ...(failReason ? { reason: failReason } : {}),
          checkEvent,
          burstMs,
          blocksVerified,
          awardedEvent,
          status
        }
      })

    const claimRewards: SwarmXpRewardsServiceApi["claimRewards"] = (input) =>
      Effect.gen(function*() {
        const nowMs = yield* resolveNowMs(input.nowMs)
        if (!creditLedger.grantCredits) {
          return yield* Effect.fail(
            new SwarmXpError("CreditLedgerService does not support promotional grants in this deployment.", 503, "credits_unavailable")
          )
        }
        const ghId = input.githubUserId?.trim() || null
        if (ghId) {
          const owner = accountByGithubId.get(ghId)
          if (owner && owner !== input.accountId) {
            return yield* Effect.fail(
              new SwarmXpError("This GitHub identity already claims Swarm XP credits under another account.", 409, "sybil_limit_reached")
            )
          }
          accountByGithubId.set(ghId, input.accountId)
        }

        const hydrated = yield* hydrateAccountFromConvex(input.accountId, formatUtcMonthKey(nowMs))
        const state = computeEligibleUnclaimedGrants(input.accountId, nowMs, hydrated)
        if (state.promoClaimsHalted) {
          return yield* Effect.fail(
            new SwarmXpError(
              "Promotional credit claims are halted due to a confirmed PA_VERDICT_STRIKE revocation.",
              403,
              "promo_claims_halted"
            )
          )
        }
        const newGrants: Array<SwarmXpGrantRecord> = []
        const skippedReasons: Array<string> = []
        let grantedMicros = 0

        if (state.candidates.length === 0) {
          if (state.accountMonthlyEarned >= monthlyAccountCapMicros) {
            skippedReasons.push("monthly_cap_reached")
          } else if (state.globalPoolRemainingMicros <= 0) {
            skippedReasons.push("budget_pool_exhausted")
          } else {
            skippedReasons.push("no_claimable_rewards")
          }
        }

        for (const c of state.candidates) {
          if (convexAdmin) {
            const reserveRes = yield* convexAdmin
              .mutation<ReserveEpochBudgetConvexResult>("swarmXp:reserveEpochBudgetInternal", {
                monthKey: state.monthKey,
                defaultBudgetMicros: globalMonthlyPoolMicros,
                deltaMicros: c.amountMicros,
                nowMs
              })
              .pipe(Effect.mapError(mapConvexErr("reserveEpochBudgetInternal")))
            if (!reserveRes.ok) {
              skippedReasons.push(reserveRes.code ?? "budget_pool_exhausted")
              continue
            }
          }
          const expiresAtMs = nowMs + SWARM_XP_CREDIT_EXPIRY_MS
          const res = yield* creditLedger.grantCredits({
            accountId: input.accountId,
            grantId: c.grantId,
            amountMicros: c.amountMicros,
            expiresAtMs,
            grantType: c.grantType,
            reason: c.reason,
            nowMs
          })
          if (res.ok && !res.alreadyGranted) {
            const stored: StoredGrantRecord = {
              grantId: c.grantId,
              accountId: input.accountId,
              githubUserId: ghId,
              grantType: c.grantType,
              reason: c.reason,
              amountMicros: c.amountMicros,
              grantedAtMs: nowMs,
              expiresAtMs,
              awardEventId: c.awardEventId,
              monthKey: state.monthKey,
              revoked: false
            }
            grantsById.set(c.grantId, stored)
            grantedMicros += c.amountMicros
            newGrants.push({
              grantId: stored.grantId,
              grantType: stored.grantType,
              reason: stored.reason,
              amountMicros: stored.amountMicros,
              grantedAtMs: stored.grantedAtMs,
              expiresAtMs: stored.expiresAtMs,
              revoked: false
            })
          } else {
            skippedReasons.push(res.alreadyGranted ? `already_granted:${c.grantId}` : res.code ?? "grant_refused")
          }
        }

        const status = yield* buildStatusSnapshot(input.accountId, nowMs)
        return {
          ok: true,
          grantedMicros,
          newGrants,
          skippedReasons,
          status
        }
      })

    const revokeAward: SwarmXpRewardsServiceApi["revokeAward"] = (input) =>
      Effect.gen(function*() {
        const nowMs = yield* resolveNowMs(input.nowMs)
        const target = awards.find((a) => a.id === input.awardEventId)
        if (!target && !convexAdmin) {
          return yield* Effect.fail(new SwarmXpError("Award event ID not found.", 404, "award_not_found"))
        }
        const reason = input.reason.trim() || "revoked_by_referee"
        const revEvent = buildSwarmRevocationEvent(
          refPriv,
          {
            v: 1,
            requires: [],
            type: "revocation",
            award: {
              id: input.awardEventId,
              pubkey: refereePubkey,
              kind: SWARM_XP_KINDS.award
            },
            reason
          },
          Math.floor(nowMs / 1000)
        )
        if (convexAdmin) {
          const revRes = yield* convexAdmin
            .mutation<RevokeVerifiedAwardConvexResult>("swarmXp:revokeVerifiedAwardInternal", {
              awardEventId: input.awardEventId,
              revocationEventId: revEvent.id,
              revocationReason: reason,
              revokedAtMs: nowMs
            })
            .pipe(Effect.mapError(mapConvexErr("revokeVerifiedAwardInternal")))
          if (!target && !revRes.ok) {
            return yield* Effect.fail(new SwarmXpError("Award event ID not found.", 404, "award_not_found"))
          }
        }
        revocations.push(revEvent)

        if (options.nostrPublisher) {
          yield* options.nostrPublisher.publishSignedEvent(revEvent).pipe(Effect.ignore)
        }

        // Claw back unspent Pro credit grants issued for this award ID.
        let clawedBackMicros = 0
        for (const g of grantsById.values()) {
          if (g.awardEventId === input.awardEventId && !g.revoked) {
            g.revoked = true
            const summary = yield* creditLedger.getAccountSummary(g.accountId, nowMs)
            const clawback = Math.min(g.amountMicros, summary.balanceUsdMicros)
            if (clawback > 0) {
              const ded = yield* creditLedger.deduct({
                accountId: g.accountId,
                amountMicros: clawback,
                reason: `swarm_award_revoked:${input.awardEventId}`,
                nowMs
              })
              clawedBackMicros += ded.deductedMicros
            }
          }
        }

        return {
          ok: true,
          revocationEvent: revEvent,
          clawedBackMicros
        }
      })

    const {
      recordPylonAward,
      revokePylonStrike,
      getActivePeerStrikeCooldown,
      registerBlindCanaryEpoch,
      getBlindCanaryEpoch,
      retireBlindCanaryEpoch,
      adjudicateBlindCanary,
      resolveIdentityAccountByPubkey,
      computePersistedPylonXpForPubkey
    } = createPylonXpHandlers<SwarmXpError>({
      refPriv,
      refereePubkey,
      checkerPubkey,
      resolveNowMs,
      creditLedger,
      convexAdmin,
      nostrPublisher: options.nostrPublisher,
      linksByPubkey,
      pylonAwardsById,
      pylonAwardsByUniquenessKey,
      revokedPylonAwardIds,
      revocations,
      promoHaltedAccounts,
      peerStrikeCooldowns,
      blindCanaryEpochs,
      buyerFundedPayoutsByGrantId,
      grantsById,
      hydrateIdentityLinksFromConvex,
      buildStatusSnapshot,
      mapConvexErr,
      makeError: (message, status, code) => new SwarmXpError(message, status, code as SwarmXpErrorCode)
    })

    const getPeerStrikeCount: SwarmXpRewardsServiceApi["getPeerStrikeCount"] = (
      providerPubkey,
      nowMsInput
    ) =>
      getActivePeerStrikeCooldown(providerPubkey, nowMsInput).pipe(
        Effect.map((rec) => rec?.strikes ?? 0)
      )

    const getPylonRouterReputation: SwarmXpRewardsServiceApi["getPylonRouterReputation"] = (
      providerPubkey,
      nowMsInput
    ) =>
      Effect.gen(function*() {
        const nowMs = yield* resolveNowMs(nowMsInput)
        const [cooldown, pylonXp] = yield* Effect.all([
          getActivePeerStrikeCooldown(providerPubkey, nowMs),
          computePersistedPylonXpForPubkey(providerPubkey)
        ])
        const levelInfo = computeTrainerLevel(pylonXp)
        return {
          pylonPubkey: providerPubkey,
          pylonXp,
          pylonXpLevel: levelInfo.level,
          strikes: cooldown?.strikes ?? 0,
          cooldownUntilMs: cooldown?.cooldownUntilMs ?? null
        }
      })

    const getAccountStatus: SwarmXpRewardsServiceApi["getAccountStatus"] = (accountId, nowMsInput) =>
      Effect.gen(function*() {
        const nowMs = yield* resolveNowMs(nowMsInput)
        return yield* buildStatusSnapshot(accountId, nowMs)
      })

    return {
      persistenceMode,
      hasOutboundPublisher: Boolean(options.nostrPublisher),
      refereePubkey,
      checkerPubkey,
      registerQuest,
      linkSeederKey,
      createChallenge,
      submitChallengeProof,
      claimRewards,
      revokeAward,
      recordPylonAward,
      revokePylonStrike,
      getActivePeerStrikeCooldown,
      getPeerStrikeCount,
      getPylonRouterReputation,
      registerBlindCanaryEpoch,
      getBlindCanaryEpoch,
      retireBlindCanaryEpoch,
      adjudicateBlindCanary,
      getAccountStatus,
      resolveAccountIdByPubkey: resolveIdentityAccountByPubkey
    }
  }

  static readonly layerFromEnv: Layer.Layer<SwarmXpRewardsService, never, CreditLedgerService> =
    Layer.effect(
      SwarmXpRewardsService,
      Effect.gen(function*() {
        const creditLedger = yield* CreditLedgerService
        const convexEnv = resolveConvexAdminEnv()
        const convexAdmin = convexEnv !== null ? ConvexAdminClient.make(convexEnv) : undefined
        const nostrPublisher = yield* makeNostrRelayPublisher()
        return SwarmXpRewardsService.make(creditLedger, {
          refereePrivateKeyHex: process.env["OA_SWARM_REFEREE_NSEC"]?.trim() || undefined,
          checkerPrivateKeyHex: process.env["OA_SWARM_CHECKER_NSEC"]?.trim() || undefined,
          nostrPublisher,
          ...(convexAdmin ? { convexAdmin } : {})
        })
      })
    )
}
