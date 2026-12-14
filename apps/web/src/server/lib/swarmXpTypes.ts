// Firm reason: 6 (Shared types, pinned quest catalog, and block sampling helpers for SwarmXpRewardsService #14534 #14661)
import crypto from "node:crypto"
import { Data, type Effect } from "effect"
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import type {
  Bep52BlockProof,
  SwarmSeedQuestBody,
  SwarmXpGrantRecord,
  SwarmXpStatusSnapshot
} from "@openagentsinc/shared/swarm-xp.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import type {
  AdjudicateBlindCanaryInput,
  AdjudicateBlindCanaryResult,
  BlindCanaryEpochPublicView,
  PeerStrikeCooldownRecord,
  PylonStrikeRevokeInput,
  PylonStrikeRevokeResult,
  PylonXpAwardInput,
  PylonXpAwardResult,
  RegisterBlindCanaryEpochInput,
  RetireBlindCanaryEpochInput
} from "../PylonXpRewardsHelper.ts"
import type { NostrRelayPublisherApi } from "./nostrRelayPublisher.ts"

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

export interface PylonRouterReputationSnapshot {
  readonly pylonPubkey: string
  readonly pylonXp: number
  readonly pylonXpLevel: number
  readonly strikes: number
  readonly cooldownUntilMs: number | null
}

export interface LinkedSeederRecord {
  readonly accountId: string
  readonly seederPubkey: string
  readonly githubUserId: string | null
  readonly linkEvent: SignedNostrEvent
  readonly linkedAtMs: number
}

export interface PendingChallengeRecord {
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

export interface StoredQuestRecord {
  readonly event: SignedNostrEvent
  readonly body: SwarmSeedQuestBody
  readonly coordinate: string
  readonly expectedBytes: number
  readonly observedSeeders: number
}

export interface StoredGrantRecord {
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

export const DEFAULT_PINNED_SWARM_MODELS: ReadonlyArray<Omit<SwarmXpCatalogQuestConfig, "questId">> =
  [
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

export const HEX_64_RE = /^[0-9a-f]{64}$/
export const CHALLENGE_TTL_MS = 30_000
export const MAX_KEYS_PER_ACCOUNT = 4

export const formatUtcMonthKey = (nowMs: number): string => {
  const d = new Date(nowMs)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`
}

export const sampleDistinctBlockIndices = (
  totalBlocks: number,
  count: number
): ReadonlyArray<number> => {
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
  }) => Effect.Effect<
    { readonly ok: true; readonly seederPubkey: string; readonly status: SwarmXpStatusSnapshot },
    SwarmXpError
  >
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
  readonly getPeerStrikeCount: (providerPubkey: string, nowMs?: number) => Effect.Effect<number>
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
